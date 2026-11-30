import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configuracaoBaseDadosE2e } from './e2e-database-safety';

const WAIT_TIMEOUT_MS = 4000;
const LOCK_TIMEOUT_MS = 10000;
const POLL_INTERVAL_MS = 25;

const schema = `t44_lock_${randomUUID().replace(/-/g, '')}`;
const applicationPrefix = `t44-${randomUUID()}`;
const connection = configuracaoBaseDadosE2e();

function criarLigacao(sufixo: string): Client {
  return new Client({
    ...connection,
    application_name: `${applicationPrefix}-${sufixo}`,
    connectionTimeoutMillis: WAIT_TIMEOUT_MS,
    statement_timeout: 15000,
    lock_timeout: LOCK_TIMEOUT_MS,
  });
}

async function esperarPorBloqueio(
  observador: Client,
  applicationName: string,
): Promise<Record<string, unknown>> {
  const inicio = Date.now();

  while (Date.now() - inicio < WAIT_TIMEOUT_MS) {
    const resultado = await observador.query(
      `SELECT pid, wait_event_type, wait_event, query,
              pg_blocking_pids(pid) AS blocking_pids
         FROM pg_stat_activity
        WHERE application_name = $1
          AND state = 'active'
          AND wait_event_type = 'Lock'`,
      [applicationName],
    );

    if (resultado.rowCount) return resultado.rows[0];
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  throw new Error(
    `A ligação ${applicationName} não ficou bloqueada em ${WAIT_TIMEOUT_MS}ms.`,
  );
}

async function rollbackSeguro(client: Client): Promise<void> {
  await client.query('ROLLBACK').catch(() => undefined);
}

describe('T44.1-A3.1 — diagnóstico de locks PostgreSQL', () => {
  let administrador: Client;

  beforeAll(async () => {
    administrador = criarLigacao('setup');
    await administrador.connect();
    await administrador.query(`CREATE SCHEMA "${schema}"`);
    await administrador.query(`SET search_path TO "${schema}"`);
    await administrador.query(`
      CREATE TABLE memberships (
        id uuid PRIMARY KEY,
        role text NOT NULL
      );
      CREATE TABLE products (
        id uuid PRIMARY KEY,
        name text NOT NULL
      );
      INSERT INTO memberships (id, role)
      VALUES ('00000000-0000-4000-8000-000000000001', 'organizer');
      INSERT INTO products (id, name)
      VALUES ('00000000-0000-4000-8000-000000000002', 'Produto de diagnóstico');
    `);
  }, 15000);

  beforeEach(async () => {
    await administrador.query(`
      INSERT INTO memberships (id, role)
      VALUES ('00000000-0000-4000-8000-000000000001', 'organizer')
      ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role
    `);
  });

  afterAll(async () => {
    if (!administrador) return;
    await administrador.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
    await administrador.end().catch(() => undefined);
  }, 15000);

  it('FOR SHARE mantém a membership protegida enquanto outra transacção tenta eliminá-la', async () => {
    const leitor = criarLigacao('share-reader');
    const escritor = criarLigacao('share-delete');
    const observador = criarLigacao('share-observer');

    await Promise.all([leitor.connect(), escritor.connect(), observador.connect()]);

    try {
      await Promise.all([
        leitor.query(`SET search_path TO "${schema}"`),
        escritor.query(`SET search_path TO "${schema}"`),
      ]);
      await leitor.query('BEGIN');
      await leitor.query(
        'SELECT id FROM memberships WHERE id = $1 FOR SHARE',
        ['00000000-0000-4000-8000-000000000001'],
      );

      await escritor.query('BEGIN');
      const eliminacao = escritor.query(
        'DELETE FROM memberships WHERE id = $1',
        ['00000000-0000-4000-8000-000000000001'],
      );
      const espera = await esperarPorBloqueio(observador, `${applicationPrefix}-share-delete`);

      expect(espera.wait_event_type).toBe('Lock');
      expect(espera.blocking_pids).toContain(
        (await leitor.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
      );

      await leitor.query('COMMIT');
      const eliminadas = await eliminacao;
      expect(eliminadas.rowCount).toBe(1);
      await escritor.query('COMMIT');
    } finally {
      await Promise.all([rollbackSeguro(leitor), rollbackSeguro(escritor)]);
      await Promise.all([leitor.end(), escritor.end(), observador.end()]);
    }
  }, 15000);

  it('regista o ciclo produto → membership / membership → produto como deadlock PostgreSQL', async () => {
    const produtoPrimeiro = criarLigacao('product-first');
    const membershipPrimeiro = criarLigacao('membership-first');
    const observador = criarLigacao('deadlock-observer');

    await Promise.all([produtoPrimeiro.connect(), membershipPrimeiro.connect(), observador.connect()]);

    try {
      await Promise.all([
        produtoPrimeiro.query(`SET search_path TO "${schema}"`),
        membershipPrimeiro.query(`SET search_path TO "${schema}"`),
      ]);

      await produtoPrimeiro.query('BEGIN');
      await produtoPrimeiro.query(
        'SELECT id FROM products WHERE id = $1 FOR UPDATE',
        ['00000000-0000-4000-8000-000000000002'],
      );

      await membershipPrimeiro.query('BEGIN');
      await membershipPrimeiro.query(
        'SELECT id FROM memberships WHERE id = $1 FOR UPDATE',
        ['00000000-0000-4000-8000-000000000001'],
      );

      const pedidoMembership = produtoPrimeiro.query(
        'UPDATE memberships SET role = role WHERE id = $1',
        ['00000000-0000-4000-8000-000000000001'],
      );
      const espera = await esperarPorBloqueio(observador, `${applicationPrefix}-product-first`);
      expect(espera.wait_event_type).toBe('Lock');

      // O PostgreSQL escolhe a vítima do deadlock; não é garantido que seja
      // a transacção que executa o segundo UPDATE. Anexamos os handlers de
      // rejeição antes de provocar o ciclo e inspeccionamos ambos os pedidos.
      const pedidoMembershipResultado = pedidoMembership.then(
        (value) => ({ status: 'fulfilled' as const, value }),
        (reason: unknown) => ({ status: 'rejected' as const, reason }),
      );
      const pedidoProdutoResultado = membershipPrimeiro
        .query(
          'UPDATE products SET name = name WHERE id = $1',
          ['00000000-0000-4000-8000-000000000002'],
        )
        .then(
          (value) => ({ status: 'fulfilled' as const, value }),
          (reason: unknown) => ({ status: 'rejected' as const, reason }),
        );

      const resultados = await Promise.all([
        pedidoMembershipResultado,
        pedidoProdutoResultado,
      ]);
      const falhas = resultados.filter(
        (resultado) => resultado.status === 'rejected',
      );

      expect(falhas).toHaveLength(1);
      expect(
        (falhas[0] as { reason?: { code?: string } } | undefined)?.reason?.code,
      ).toBe('40P01');
      expect(
        resultados.filter((resultado) => resultado.status === 'fulfilled'),
      ).toHaveLength(1);
    } finally {
      await Promise.all([
        rollbackSeguro(produtoPrimeiro),
        rollbackSeguro(membershipPrimeiro),
      ]);
      await Promise.all([produtoPrimeiro.end(), membershipPrimeiro.end(), observador.end()]);
    }
  }, 15000);
});
