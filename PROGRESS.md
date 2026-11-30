## 2026-11-30 — T44.1-A3.1: corrigir pressuposto sobre a vítima do deadlock

**Objectivo**
Corrigir a falha detectada pela primeira execução PostgreSQL da suite diagnóstica já integrada na main.

**Falha reproduzida pela CI**
- O job Backend passou lint, testes unitários e build, mas falhou em `backend/test/t44-lock-diagnostic.e2e-spec.ts`.
- O teste assumia que o segundo `UPDATE` seria sempre a vítima do deadlock.
- O log do PostgreSQL 18 confirma que ocorreu um deadlock real (`ERROR: deadlock detected`, SQLSTATE `40P01`), mas a vítima escolhida foi o processo que executava o primeiro `UPDATE`; por isso, a variável de erro do segundo pedido ficou `undefined`.
- Não é um erro do motor PostgreSQL: é uma asserção incorrecta sobre qual das transacções será abortada.

**Correcção na main**
- Os dois pedidos que completam o ciclo passam a ter handlers de resolução/rejeição anexados antes de provocar o deadlock.
- O teste aguarda ambos os resultados e exige exactamente uma rejeição com SQLSTATE `40P01` e exactamente um pedido concluído.
- Não se assume qual das duas transacções será escolhida como vítima.
- Nenhum código de produção, entidade, migration ou dado foi alterado.

**Validação**
- CI inicial no merge `38117bc873ed001b3d71afbf4c9dde0801f8c963`: lint, testes unitários e build backend passaram; E2E falhou com 18 testes aprovados e 1 falhado no diagnóstico do deadlock.
- O log PostgreSQL confirma o deadlock real e identifica a transacção escolhida como vítima.
- Correcção commitada na main: `5bc87e435133696aff2d590f91fd3aea25380c8f`.
- Nova CI: a aguardar; a correcção ainda não está validada por execução.

**Revisão**
- **O que está bem:** isolamento por schema temporário e observação por ligação independente; o cenário de bloqueio FOR SHARE vs DELETE passou na execução que falhou.
- **O que está mal / a verificar:** o cenário de deadlock tinha uma expectativa não determinística sobre a vítima; corrigido, mas falta confirmar em CI.
- **O que acrescentar:** depois da suite de diagnóstico ficar verde, avançar para captura de SQL TypeORM e cenários com serviços reais.
- **Veredicto:** correcção limitada ao teste; não considerar T44.1-A3.1 validada até a nova CI concluir com E2E verde.

---

## 2026-11-30 — T44.1-A3.1: suite diagnóstica de locks PostgreSQL

**Objectivo**
Criar uma suite de diagnóstico de baixo nível, sem alterar serviços de produção, para observar bloqueios e reproduzir um ciclo de locks controlado.

**Feito**
- Criada `backend/test/t44-lock-diagnostic.e2e-spec.ts` na branch `test/t44-1-a3-1-postgres-lock-diagnostics`.
- A suite usa a configuração de segurança E2E existente (`configuracaoBaseDadosE2e`), exige opt-in explícito, host local e base de dados terminada em `_test` ou `_e2e`.
- Cada execução cria um schema temporário com identificador aleatório e remove-o no fim; não executa `DROP SCHEMA public` nem interfere com o reset da suite principal.
- Cenário 1: uma transacção adquire `FOR SHARE`; outra tenta eliminar a membership; o teste observa `pg_stat_activity` e `pg_blocking_pids()` antes de libertar o lock.
- Cenário 2: duas transacções adquirem produto e membership em ordem inversa; o teste espera pelo primeiro bloqueio e verifica o SQLSTATE `40P01` no segundo pedido.
- Actualizado o TODO para identificar a suite e manter a validação pendente.

**Limites**
- São testes SQL PostgreSQL de diagnóstico, não reproduções dos métodos reais de `CatalogService`, `EventService` ou `OrderService`.
- Ainda não capturam SQL emitido pelo TypeORM.
- O ciclo produto/membership é sintético e demonstra a existência do deadlock para essa ordem de aquisição; não prova que um fluxo de produção específico o reproduz.
- A suite ainda não foi executada contra PostgreSQL nesta intervenção.

**Validação**
- Código e configuração revistos através do GitHub.
- Execução local/PostgreSQL e CI: pendentes.
- Nenhuma alteração a serviços ou entidades de produção.

**Commits**
- `fc9c7ecc` — criação inicial da suite.
- `58df0762` — timeouts e observação de espera.
- `35df148c` — isolamento do estado entre cenários.
- `TODO.md` — registo da tarefa e estado pendente.

---

## 2026-11-19 — T44: leitura directa de utilizadores com membership bloqueada

**Problema confirmado**
- `UserService.findOne` obtinha os IDs de eventos do operador, carregava o utilizador e só depois verificava se este partilhava um evento. As consultas estavam separadas e não protegiam contra remoção concorrente da membership.

**Correcção**
- A leitura passou a decorrer numa única transacção `DataSource.transaction`.
- As memberships do operador são consultadas e bloqueadas com `pessimistic_read`; a membership do utilizador-alvo também é bloqueada antes de devolver os dados.
- Se o operador não tiver memberships ou o alvo não pertencer a nenhum dos seus eventos, a resposta mantém-se `404` para não revelar a existência do utilizador.
- Superadmin mantém o acesso sem membership.
- Foram acrescentados testes para memberships bloqueadas, ausência de memberships e bypass de superadmin.

**Limites**
- Esta alteração cobre a leitura directa `findOne`. `findAll` e `findByAccessCode` continuam a merecer auditoria transaccional própria; não são marcados como resolvidos neste batch.
- A transacção garante a estabilidade da autorização apenas durante esta leitura. Operações de escrita subsequentes têm de validar e bloquear a membership dentro da sua própria transacção.

**Validação**
- A validar pela CI após integração. Não foi executado deploy de produção.

---

## 2026-11-19 — Relatórios: leitura de movimentos com autorização transaccional

**Objectivo**
Eliminar a janela TOCTOU em `GET /reports/saldo`: a membership e a função financeira têm de permanecer válidas durante a leitura dos movimentos.

**Feito**
- `ReportsService.obterSaldo` passou a executar a leitura do saldo, validação da membership e consulta dos movimentos no mesmo `DataSource.transaction`.
- A membership é consultada através do mesmo `EntityManager`, com `pessimistic_read`, e a função actual é revalidada contra `FINANCE_ROLES`.
- Superadmin mantém o acesso sem membership; saldo inexistente continua a devolver lista vazia.
- A consulta dos movimentos usa o `EntityManager` da transacção e mantém ordenação por `createdAt ASC`.
- Testes acrescentados para acesso válido, membership removida, downgrade para client, superadmin, saldo inexistente e ausência de ID.
- README alinhado com o estado real do projecto e com o TODO como fonte de verdade.

**Decisões**
- A leitura dos movimentos usa `manager.find` em vez de um QueryBuilder ligado ao repositório global, garantindo que a operação permanece no mesmo contexto transaccional.
- Não é criada migration: a correcção não altera o esquema PostgreSQL.

**Validação**
- CI concluída com sucesso no commit `1e438900f89981950f4f8e90ea9d3269d67ce0a7`: backend 50 ficheiros/648 testes unitários e 17 testes E2E; frontend lint/typecheck/build e 20 ficheiros/333 testes; Browser E2E, documentação, Security e CodeQL também passaram.
- O job `Deploy produção` terminou success, mas os passos `Correr migrações de base de dados` e `Deploy via SSH` foram `skipped`; não existe prova de deploy em produção.

---

## 2026-11-19 — Correcção dos testes do fecho de caixa após CI

**Falha detectada na CI do commit `eab8016`**
- Backend: 640/642 testes passaram; dois testes do spec de fecho de caixa falharam.
- Um teste referenciava `manager` sem o extrair de `criarServico()`.
- Outro teste verificava que o repositório não era chamado, embora o mock de `EntityManager.find` delegue deliberadamente nesse repositório; a asserção não representava o contrato transaccional.

**Correcção**
- O teste de ordenação passa a obter explicitamente o `manager` devolvido pelo fixture.
- O teste de listagem confirma a chamada ao `manager.find` transaccional, em vez de inferir incorretamente a implementação interna do mock.
- Não foi alterado o comportamento de produção nem a autorização implementada.

**Validação**
- A CI anterior confirmou 640/642 testes backend, frontend, Browser E2E, documentação, Security e CodeQL verdes; apenas os dois testes acima falharam.
- A correcção fica sujeita a nova execução integral da CI após o commit.

---

## 2026-11-19 — T44: isolamento transaccional nas consultas de caixa

**Problema confirmado**
- As consultas `listarPorEvento`, `obterPorId` e `obterCaixaAberta` validavam membership através do serviço global e executavam a leitura depois, fora de uma transacção comum.
- Uma remoção/revogação de membership podia intercalar-se entre a validação e a consulta.

**Alterações**
- Criado helper de autorização de leitura que exige membership actual e bloqueia a linha com `pessimistic_read`; superadmin mantém acesso sem membership.
- As três consultas passaram a executar autorização e leitura com o mesmo EntityManager transaccional.
- A ordenação determinística da caixa aberta foi preservada.
- Testes cobrem consulta com membership válida, revogação/remoção e acesso de superadmin.

**Revisão**
- **O que está bem:** autorização e leitura deixam de ter uma janela TOCTOU; as operações de escrita de abertura/fecho já estavam transaccionais.
- **O que falta:** verificar endpoints de caixa agregados e restantes módulos que consultam recursos por ID; confirmar CI e E2E.
- **Veredicto:** alteração focada e sem mudanças de esquema; T44 permanece em curso até auditoria global.

**Validação**
- Verificação estrutural dos mocks e dos novos testes concluída.
- Testes executáveis serão confirmados pela CI após o commit.

---

## 2026-11-19 — T45: reforço dos testes de idempotência financeira

**Auditoria**
- Criação de pedidos: chave por evento/actor, hash SHA-256 do payload, advisory lock PostgreSQL, índice UNIQUE parcial e recuperação do vencedor em colisão.
- Carregamentos e descontos: advisory lock por actor/operação, hash do pedido, movimentos idempotentes e índice UNIQUE parcial.
- Estornos: chave namespaced para não colidir com outros tipos de movimento; lock do movimento original e do saldo; estornos parciais acumulam no original.
- Transferências: chave namespaced partilhada pelos movimentos de origem/destino; ambos os movimentos são verificados antes de qualquer alteração; saldos são bloqueados por ordem de evento.
- Cancelamentos de pedidos: lock do pedido, reposição de stock e reembolso na mesma transacção.

**Alterações desta sequência**
- Acrescentados testes ao replay idempotente de estorno, sem nova escrita no saldo.
- Acrescentados testes ao replay idempotente de transferência, sem duplicar os movimentos de origem/destino.
- Acrescentado teste que rejeita a reutilização da chave de estorno com montante diferente.

**Lacunas ainda abertas**
- Falta executar testes concorrentes reais em PostgreSQL para duas requisições simultâneas com a mesma chave.
- Falta verificar invariantes de fecho de caixa e reconciliação entre movimentos, saldos, pedidos e stock.
- A cobertura de estornos/transferências ainda é unitária; não substitui os testes de concorrência com DB real.

**Validação**
- Alterações preparadas para CI; não foram executadas localmente nesta sessão.
- Sem alterações de esquema ou migrations.

---

## 2026-11-19 — T44: alinhar testes legados à autorização transaccional

**Resultado da primeira CI do commit `0bd3ca7`**
- Lint backend passou.
- Frontend (lint, typecheck, Vitest e build) passou.
- Documentação passou.
- Backend Vitest: 631/636 passaram; 5 falhas concentradas no spec do catálogo.
- As falhas eram expectativas/mocks desactualizados: dois testes de auditoria passavam actor vazio; os restantes cenários de isolamento ainda simulavam `MembershipService.assertMember` em vez da leitura bloqueada da membership pelo `EntityManager`.

**Correcção**
- Os testes de auditoria usam agora um actor autenticado.
- Os cenários cross-event simulam a ausência da membership no `EntityManager` transaccional e verificam o lock `pessimistic_read`.
- O teste de duplicação de produto de outro evento verifica a mesma autorização transaccional.

**Validação**
- Correcção preparada para nova CI; ainda não validada.
- O build backend e os E2E foram ignorados pela falha anterior nos testes unitários.

---

## 2026-11-19 — T44: autorização transaccional nas mutações restantes do catálogo

**Problema confirmado**
- `update`, `duplicate`, `importProducts` e `softRemove` verificavam membership fora da transacção de escrita e não confirmavam a event-role actual.
- Um utilizador cuja função fosse reduzida para `cashier` (ou cuja membership fosse removida) podia passar a verificação anterior e concluir uma mutação depois da revogação.

**Alterações**
- `update`, `duplicate` e `softRemove` bloqueiam o produto com `pessimistic_write`, revalidam `MANAGEMENT_ROLES` com `pessimistic_read` na membership e escrevem na mesma transacção.
- `importProducts` bloqueia as memberships dos eventos de origem e destino por ordem determinística, confirma permissões de gestão em ambos e executa criação de categorias/produtos na mesma transacção.
- O callback de auditoria continua a receber o snapshot anterior antes da escrita.
- Foram acrescentados testes para downgrade de role, membership removida e soft delete transaccional; os testes de importação verificam os locks das duas memberships.

**Revisão do batch**
- **O que está bem:** autorização e escrita partilham a mesma transacção; importações cruzadas bloqueiam memberships por ordem estável; duplicação mantém o produto inactivo e com stock zero.
- **O que está mal / a verificar:** os novos testes ainda precisam de CI; falta rever os restantes endpoints com IDs directos, a integridade da categoria em updates e a cobertura financeira T43/T45.
- **O que acrescentar:** continuar a auditoria de isolamento em endpoints agregados e depois avançar para concorrência/idempotência de pedidos e movimentos financeiros.
- **Veredicto:** alteração preparada para integração directa na main; T44 permanece em curso até CI e auditoria residual.

**Validação**
- O ambiente desta sessão não consegue clonar GitHub; a validação executável será feita pela CI após o commit.
- Sem migrations ou alterações de esquema.

---

## 2026-11-18 — T44: corrigir mocks e completar testes de criação de produtos

**Falha da CI**
- A execução do commit `b0fbfba` passou frontend, Browser E2E, documentação e CodeQL, mas o backend falhou num teste de isolamento: `manager.transaction` estava declarado como `null` no mock e o teste tentou chamar `mockImplementation`.
- 628/629 testes passaram. A falha era do teste, não do serviço.

**Correcção**
- O teste cross-event passa a atribuir directamente a função mock de transacção.
- Acrescentados testes próprios para criação de produto após downgrade da event-role para `cashier` e após remoção da membership; ambos confirmam ausência de escrita.
- Consolidado o import de `EntityManager` com os restantes imports do TypeORM.

**Validação**
- Correcção preparada para nova CI; ainda não validada. T44 permanece aberta.

---

## 2026-11-18 — T44: autorização transaccional na criação de produtos

**Problema confirmado**
- `POST /products` tinha `@Roles(MANAGEMENT_ROLES)`, mas o serviço só confirmava membership, permitindo uma janela entre a validação do guard e a escrita se a event-role fosse reduzida.

**Alterações**
- A criação de produtos associados a um evento passou a validar a event-role actual sob `pessimistic_read` dentro da transacção de escrita.
- Superadmin mantém o bypass explícito; utilizadores sem membership ou sem função de gestão são recusados.
- Acrescentados testes para downgrade para cashier e remoção da membership; ambos verificam que não há escrita.

**Validação**
- Alteração ainda não integrada nem validada pela CI. T44 permanece aberta.

---

## 2026-11-18 — T44: validação do acerto de stock e estado dos gates

**Validação do commit `4a6d1f1`**
- CI completa com sucesso: backend (lint, testes unitários, build e E2E PostgreSQL/Redis), frontend (lint, typecheck, Vitest e build), Browser E2E e documentação.
- CodeQL passou.
- Gitleaks e testes de regressão de cache privado PWA passaram.
- Security continua a falhar exclusivamente na auditoria de dependências: 4 alertas altos transitivos de `picomatch` (GHSA-fc5q-39xc-vjpf). O advisory afecta versões até 4.0.7 e não identifica versão corrigida; `npm audit fix --force` tenta uma alteração incompatível do TypeORM. Não aplicar downgrade major nem override para uma versão vulnerável.
- O job de deploy aparece verde, mas os passos de migração e SSH foram ignorados. Não existe confirmação de deploy em produção.

**Próxima revisão**
- Continuar a auditoria dos métodos de mutação do catálogo e de operações que recebem IDs directos, com revalidação da event-role na mesma transacção da escrita.
- T44 permanece aberta.

---

## 2026-11-18 — T44: autorização transaccional no acerto de stock

**Problema confirmado**
- A rota de stock estava protegida por RolesGuard, mas o serviço apenas confirmava a existência da membership depois de bloquear o produto. Uma role reduzida entre o guard e a escrita ainda permitia o acerto.

**Alterações**
- CatalogService.ajustarStock() bloqueia a membership com pessimistic_read dentro da mesma transacção do produto e exige MANAGEMENT_ROLES na role actual.
- Acrescentados testes para downgrade para cashier e remoção da membership; em ambos os casos não pode haver escrita.

**Validação**
- Alteração ainda não integrada nem validada pela CI. T44 permanece aberta.

---

## 2026-11-18 — T44: revalidar permissões em caixa, cozinha e entrega

**Problema confirmado**
- Abertura/fecho de caixa, transições de pedidos na cozinha e entrega pelo ecrã público dependiam da role verificada antes do início da transacção. Em algumas rotas, a transacção voltava a confirmar apenas a existência da membership, não a role actual.

**Alterações**
- Caixa: abertura e fecho passam a bloquear a membership, validar FINANCE_ROLES e executar a escrita na mesma transacção.
- Cozinha: a transição bloqueia a membership e valida KITCHEN_ROLES; a permissão de reembolso usa a event-role actual, não a role global do JWT.
- Ecrã público: a entrega bloqueia a membership e confirma STAFF_ROLES antes de actualizar o pedido.
- Testes acrescentados para downgrade de role entre a validação inicial e a escrita.

**Validação**
- CI do commit `6a08d72`: 626 testes unitários passaram e lint não reportou erros; o build backend falhou por TS2345 no uso de `STAFF_ROLES.includes(string)`. Frontend passou lint, typecheck, Vitest e build. Documentação passou; Browser E2E foi cancelado pela execução seguinte. CodeQL passou; Security falhou apenas pelo advisory transitivo de `picomatch`.
- Corrigida a comparação de roles com `STAFF_ROLES.some(...)`; nova CI aguarda validação. T44 permanece aberta.

---

## 2026-11-18 — T44: revalidar operações de saldo na transacção

**Problema confirmado**
- As rotas de extensão, desarquivamento e notificação verificavam a membership no controller e depois escreviam o saldo fora de uma transacção. Uma remoção ou alteração da role entre a verificação e a escrita podia permitir concluir uma operação após a revogação.

**Alterações**
- O controller passa o actor autenticado ao serviço; a autorização deixa de depender apenas da verificação anterior do guard.
- O helper transaccional comum verifica a membership actual e a event-role sob lock partilhado, cobrindo carregamento, desconto, estorno, transferência, extensão, desarquivamento e notificação; apenas FINANCE_ROLES ou superadmin podem prosseguir.
- A linha do saldo é bloqueada com pessimistic_write e a alteração é guardada na mesma transacção.
- Testes cobrem o lock da membership/saldo e a rejeição quando a role foi reduzida para cliente antes da escrita, incluindo o helper usado pelas operações financeiras existentes; os testes de auditoria continuam a verificar snapshots before/after.

**Validação**
- O commit `8d15d95` passou backend (lint, testes unitários, build e E2E PostgreSQL/Redis) e frontend (lint, typecheck, Vitest e build). Browser E2E ainda estava a instalar Chromium; CodeQL e Security estavam em execução. As alterações desta entrada ainda aguardam CI.
- T44 permanece aberta.

---

## 2026-11-18 — T44: corrigir dependência do gateway nos testes de autenticação

**Problema confirmado na CI do commit `3db5710`**
- O job Backend executou lint com sucesso, mas 5 testes falharam em `backend/test/auth.controller.spec.ts` porque o módulo Nest de testes não registava o provider `OrderGateway`, agora injectado em `AuthController`.
- O mock do fluxo `enter-event` também não devolvia `replacedEventIds`, campo interno iterado pelo controller.

**Correcção**
- Registado um mock explícito de `OrderGateway` no módulo de testes.
- O cenário sem substituições devolve uma lista vazia e verifica que não há revogação.
- Acrescentado cenário `replace=true` que verifica a revogação de cada evento substituído e confirma que os IDs internos não aparecem na resposta HTTP.

**Validação**
- A CI do commit `3db5710`: backend 614/619 testes passaram; os 5 falhados pertencem ao mesmo spec e decorrem da dependência não fornecida. Frontend, Browser E2E, documentação e CodeQL passaram.
- O commit `800cab5` corrigiu o provider e os mocks. Backend (lint, testes unitários, build e E2E), frontend (lint, typecheck, Vitest e build), documentação e CodeQL passaram. Browser E2E ainda estava a instalar Chromium na última consulta. Security mantém 4 vulnerabilidades altas transitivas de `picomatch`; não aplicar downgrade major automático.
- Deploy Vercel bloqueado pelo limite de builds; não há deploy confirmado.
- T44 permanece aberta.

---

## 2026-11-17 — T44: revogação no fluxo enter-event com replace=true

**Problema confirmado**
- `EventService.entrar()` removia memberships antigas quando `replace=true`, mas não comunicava os eventos afectados ao gateway. Sockets já ligados continuavam nas rooms de pedidos/planta.

**Alterações**
- `EventService.entrar()` carrega as relações dos memberships removidos e devolve internamente `replacedEventIds`.
- `AuthService.entrar()` propaga esse resultado ao controller.
- `AuthController.enterEvent()` chama `OrderGateway.revogarAcessoEvento()` para cada evento substituído.
- A resposta HTTP mantém o contrato público anterior (`eventId`, `eventName`, `replaces`); os IDs internos nunca são expostos.
- Criados testes para os IDs devolvidos pelo serviço e para a revogação/contrato da resposta no controller.

**Validação**
- A CI do commit `c9a23ed` passou em backend, frontend, Browser E2E, documentação e CodeQL.
- Security continua bloqueado por 4 alertas altos transitivos de `picomatch` (GHSA-fc5q-39xc-vjpf); não foi aplicado downgrade major de TypeORM.
- Esta nova alteração aguarda validação CI. Não declarar T44 concluída.

---

## 2026-11-17 — T44: revogação imediata de rooms WebSocket

**Problema confirmado**
- A autorização de `joinEvent` e `joinEventPlanta` era validada no momento da entrada. Alterar/remover a membership depois não retirava sockets já ligados das rooms do evento.

**Alterações**
- `OrderGateway.revogarAcessoEvento` retira, em todas as sockets locais do utilizador, as rooms de pedidos e de planta do evento e emite `membership:revoked`.
- O canal Redis `membership:revoked` propaga a invalidação às restantes instâncias.
- `EventController` chama a revogação depois de atribuir/alterar ou remover uma membership.
- Acrescentados testes para revogação local, publicação Redis e consumo da mensagem numa instância remota.

**Limitações**
- Se Redis estiver configurado mas indisponível, a revogação é local e o gateway regista um aviso; o modo multi-instância não pode garantir propagação sem o broker.
- O fluxo `POST /auth/enter-event` com `replace=true` remove memberships no serviço de autenticação e ainda precisa de ligar a mesma invalidação.
- Não há revalidação periódica de permissões em operações longas; os sockets são expulsos das rooms após a alteração explícita de membership via administração.

**Validação**
- Testes adicionados; gates remotos ainda por executar. Não declarar T44 concluída.
- Sem migrations, alterações de dados ou deploy nesta alteração.

---

## 2026-11-17 — recuperação da CI e autorização por evento

**Falhas reproduzidas na CI**
- O build NestJS falhava em `backend/src/websocket/order.gateway.ts:322`: `STAFF_ROLES.includes(role)` exigia o tipo literal derivado de `ROLES`, enquanto `MembershipService.roleEfetiva` devolve `string`.
- O Browser E2E não chegava a arrancar o backend porque dependia do build anterior.
- A auditoria de produção continua a encontrar quatro ocorrências do advisory ReDoS de `picomatch` transitivo via TypeORM; o npm propõe downgrade major, que não é uma correcção segura automática.

**Correcções**
- A verificação de role no gateway usa agora comparação por `some`, mantendo a validação em runtime sem forçar casts.
- `RolesGuard` reconhece também `params.eventoId`, usado pela rota `/cash-closure/event/:eventoId`.
- Testes positivos e negativos cobrem memberships mistas nessa rota, garantindo que a role do evento indicado é a única usada para a autorização.

**Validação**
- A CI do commit anterior confirmou frontend lint/build e testes unitários backend, mas backend build e Browser E2E falharam devido ao erro de tipo acima.
- Esta correcção foi integrada na `main`; aguardar a nova CI para confirmar typecheck, testes, builds e Browser E2E.
- A auditoria de dependências permanece bloqueada por advisory sem versão corrigida; não foi aplicado downgrade major nem override especulativo.
- Gitleaks, PWA private-cache e CodeQL passaram na execução anterior.
- Sem alterações à base de dados, migrations ou deploy.

---

## 2026-11-17 — T44: lookup de produto e rooms WebSocket

**Novos riscos corrigidos**
- `GET /products/:id` devolvia o produto encontrado sem validar se o utilizador pertencia ao evento do produto. Um UUID conhecido permitia leitura cross-event.
- `OrderGateway.handleJoinEvent` permitia que qualquer membro, incluindo `client`, entrasse na room do evento e recebesse actualizações de todos os pedidos desse evento.

**Alterações directas na main**
- `CatalogService.findOne` valida agora a membership no evento associado ao produto; superadmin mantém acesso global.
- `OrderGateway.handleJoinEvent` resolve a event-role actual na base de dados e só permite `STAFF_ROLES`. Clientes recebem erro e não entram na room de pedidos; a room de planta mantém a política mais restrita `MANAGEMENT_ROLES`.
- Removida a dependência directa do gateway sobre o repositório de memberships; usa o serviço comum de memberships para a decisão de autorização.

**Testes**
- CatalogService: produto do evento, rejeição de utilizador de outro evento e excepção superadmin.
- OrderGateway: staff autorizado, membership inexistente e cliente impedido de subscrever o fluxo global.
- Os testes da primeira ronda T44 passaram na CI do commit `6c3ee03`; estes novos testes ainda aguardam CI.

**Commits**
- `09267ef` / `5273337` — validar membership no lookup directo de produto e testes.
- `69becd6` / `c3b44f0` — restringir room de pedidos a staff e testes.
- `ddd2c0b` — remover mock redundante do gateway.

**Âmbito ainda em aberto**
- Revisão sistemática de todos os endpoints com IDs directos, relatórios, exportações e operações administrativas.
- Rever a emissão de eventos para rooms sem `eventId`, revogação de membership com sockets já ligados e revalidação de permissões em operações longas.
- Não foi feito deploy nem alteração à base de dados.

---

## 2026-11-17 — T44: primeira ronda de isolamento multi-evento

**Riscos confirmados**
- O guard usava a role global quando um pedido não tinha um único `eventId`. Com memberships diferentes, isso podia elevar permissões numa rota agregada.
- Listagens de pedidos e catálogo usavam a role global do JWT para decidir o alcance, podendo expor pedidos ou produtos de eventos onde a pessoa só tinha role `client`.
- A consulta de saldo a terceiros também decidia client/staff pela role global.
- O cancelamento e alteração de estado de pedidos usavam a role global para decidir se o utilizador era cliente ou staff, incluindo a validação de reembolso.

**Correcções directas na main**
- Adicionado `MembershipService.rolesEfetivas`: em operações com eventos explícitos valida cada membership; em endpoints agregados devolve as roles de todas as memberships. Superadmin mantém a excepção global.
- `RolesGuard` reconhece `eventId`, `fromEventId`, `toEventId`, `sourceEventId` e `targetEventId`; operações multi-evento exigem a role permitida em todos os eventos envolvidos. Rotas agregadas só passam se todas as event-roles satisfizerem a política.
- Listagens agregadas de pedidos usam a união dos pedidos próprios nos eventos em que a pessoa é `client` e dos pedidos dos eventos em que é staff, sem misturar os âmbitos.
- Cancelamento e transição de estado dos pedidos passam a usar a role da membership do evento do pedido; a role é revalidada dentro da transacção.
- O consumo de saldo na criação do pedido usa a event-role obtida para o evento, não a role global.
- Consultas de saldo a terceiros exigem evento explícito, membership e `FINANCE_ROLES` nesse evento; sem evento só é permitido consultar os próprios saldos.
- Catálogo e categorias passam a filtrar pelos eventos onde o utilizador tem membership; `includeInactive` é decidido pela event-role ou por todas as roles no âmbito agregado.

**Testes acrescentados/actualizados**
- RolesGuard: memberships mistas, agregação segura, importação entre eventos e transferência origem/destino.
- OrderService: pedidos de clientes e staff em eventos diferentes; bloqueio de cancelamento de pedidos de terceiros quando a event-role é `client`, apesar de role global `organizer`.
- BalanceController: consultas de saldo com event-role diferente da role global e bloqueio de consulta a terceiros sem `eventId`.
- CatalogService/Controller: filtros por eventos, categorias e acesso a inactivos pela event-role.

**Commits principais**
- `90c26fe`, `740b442`, `99840b6` — roles agregadas e guard multi-evento.
- `7d845b3`, `aef4003`, `44a149d`, `824f8d1` — pedidos e consumo de saldo por event-role.
- `cecc518`, `35e3d9e`, `a62fe05` — acesso a saldos.
- `d2f9312`, `93c7a1f`, `1aa7bfd`, `6a2e929` — catálogo e categorias por evento.
- Este registo e a actualização do TODO ficam no commit seguinte.

**Validação**
- Código e testes estão na `main`; a CI desta ronda ainda não terminou.
- T44 permanece em curso: faltam revisão de todos os endpoints com IDs directos, WebSocket/gateways, operações administrativas restantes e testes de revogação concorrente de memberships.
- Sem deploy, migrações ou alterações à base de dados.

---

## 2026-11-17 — Validação concluída da auditoria bilateral

**CI no commit `674651b`**
- Frontend lint/build: sucesso.
- Backend lint, testes unitários, build e E2E com PostgreSQL/Redis: sucesso.
- Browser E2E (realtime da planta e cabeçalhos): sucesso.
- Verificação documental: sucesso.
- CodeQL: sucesso.
- Job `Deploy produção`: conclusão `success`, mas os passos `Correr migrações de base de dados` e `Deploy via SSH` ficaram `skipped`; não houve migração nem publicação confirmada.

**Resultado T43**
- A auditoria bilateral de transferências passou na CI, incluindo os testes do interceptor e do serviço de saldo.
- Cada transferência gera um registo associado ao saldo e evento de origem e outro ao saldo e evento de destino; pares repetidos são deduplicados.
- T43 continua em curso: ainda falta cobrir de forma sistemática os restantes domínios administrativos e desenhar uma estratégia transaccional/outbox para que falhas na persistência da auditoria não deixem operações financeiras sem trilho durável.

**Segurança**
- Gitleaks e regressão PWA passaram.
- O job de dependências continua a falhar exclusivamente na política de vulnerabilidades de produção: `picomatch <=4.0.7` via TypeORM 1.1.3/tinyglobby/fdir. O advisory não publica versão corrigida; não foi aplicado downgrade major automático.
- CodeQL passou.

**Estado operacional**
- Sem deploy confirmado, sem migrações executadas e sem alteração à base de dados.
- T42 continua em curso pela falta de observabilidade e validação de Redis num ambiente real.
- T64 continua em curso até existir correcção upstream ou mitigação compatível e testada.

---

## 2026-11-17 — T43: auditoria bilateral de transferências entre eventos

**Problema identificado**
- Uma transferência de saldo entre eventos era registada apenas com o `eventId` de destino. O tesoureiro do evento de origem não conseguia encontrar esse movimento no âmbito de auditoria do seu evento, apesar de o saldo de origem ter sido debitado.

**Alterações directas na main**
- `SnapshotAuditoria` aceita agora alvos de auditoria explícitos, cada um com `eventId` e `entityId`.
- O interceptor grava um registo por alvo, deduplicando pares iguais de evento/entidade e mantendo os mesmos detalhes/snapshot.
- Transferências normais e replays idempotentes emitem registos para o saldo de origem no evento de origem e para o saldo de destino no evento de destino.
- O caminho de sucesso e o caminho de erro usam a mesma lista de alvos, para preservar a visibilidade bilateral se a operação falhar depois de o snapshot ser preparado.
- Testes do interceptor verificam dois registos, os dois pares evento/saldo e a deduplicação; teste de BalanceService valida os alvos transmitidos pelo serviço.
- Removida uma declaração redundante detectada durante a revisão estática do código.

**Commits**
- `c8f55a6` — suporte a alvos múltiplos na auditoria.
- `0d9cf63` — associar transferências aos saldos de origem/destino.
- `c30586e` — teste de visibilidade bilateral e deduplicação.
- `5b9d509` — teste do snapshot do serviço.
- `80cb105` — limpeza do caminho de erro.

**Validação**
- A CI do commit anterior `d94c9a5` passou: backend lint/unit/build/PostgreSQL E2E, frontend lint/build, browser E2E, documentação e CodeQL.
- A nova alteração bilateral foi feita depois dessa execução e ainda aguarda a sua própria CI.
- A auditoria de dependências continua a falhar pelo advisory sem versão corrigida de `picomatch`; Gitleaks e PWA regressions passaram.
- Não foi executado deploy nem migração nesta alteração.

---

## 2026-11-17 — CI integrada e melhoria da auditoria administrativa

**Validação da main**
- Commit `08fa452`: CI concluída com sucesso — frontend (lint/build), backend (lint/testes/build/E2E), Browser E2E e verificação documental.
- CodeQL concluído com sucesso.
- O job `Deploy produção` terminou com conclusão `success`, mas os passos `Correr migrações de base de dados` e `Deploy via SSH` foram `skipped`. Portanto, esta execução não comprova publicação em produção.
- O workflow Security passou Gitleaks e os testes de regressão PWA; falhou apenas na imposição da auditoria de dependências.

**T43 — Alterações directas na main**
- O interceptor de auditoria passa a usar IDs UUID devolvidos pela operação quando uma criação não tem ID no URL: evento criado, pedido criado e utilizador criado.
- Para pedidos e outros recursos, deriva o evento apenas de campos explícitos `eventId`, `event.id`, `order.event.id` ou `balance.event.id`; para criação de evento usa o próprio `data.id`.
- O caminho de erro também respeita os overrides de entidade e evento definidos pelo serviço.
- As acções de importação, duplicação e alteração de membros passam a ser identificadas como `IMPORT`, `DUPLICATE` e `MEMBER`, em vez de ficarem indistintas como CREATE/DELETE.
- Testes unitários acrescentados para estes cenários.

**T64 — Diagnóstico de dependências**
- O artefacto da CI confirma 4 vulnerabilidades altas em produção, todas provenientes do mesmo advisory ReDoS em `picomatch <=4.0.7` (GHSA-fc5q-39xc-vjpf / CVE-2026-112366), através de `typeorm@1.1.3 → tinyglobby → fdir/picomatch`.
- O GitHub Advisory declara explicitamente que ainda não existe versão corrigida. A sugestão automática do npm é trocar TypeORM 1.1.3 por 0.3.31, uma alteração major e incompatível com a versão declarada; não foi aplicada.
- O alerta foi mantido visível no TODO. A mitigação segura depende de patch upstream ou de uma alternativa de dependência validada. A aplicação não aceita actualmente padrões glob fornecidos pelo utilizador nas rotas públicas conhecidas, mas isso não elimina a vulnerabilidade da árvore de produção.

**Commits**
- `179bf2b` — derivar IDs de auditoria nas criações.
- `08c4aff` — testes de criação, importação, duplicação e membros.
- `6e1b626` — correcção da fixture local de teste.
- Este registo fica no commit seguinte.

**Estado**
- T42 permanece em curso: CI passou, mas falta observabilidade e validar Redis em deployment real.
- T43 permanece em curso: cobertura melhorada, falta outbox/atomicidade e auditoria de todos os domínios.
- T64 permanece em curso devido ao advisory sem patch disponível.
- Nenhuma migração ou publicação foi executada nesta validação.

---

## 2026-11-17 — T42: correcção após falha real de teste

**Falha detectada pela CI**
- A primeira execução completa do backend encontrou um teste em que, após uma falha Redis em modo desenvolvimento, a contagem local ainda podia bloquear o pedido quando o processo passava para `NODE_ENV=production`.
- A causa estava na verificação do limiar local, executada antes da decisão de usar Redis, tanto no middleware geral como no de login.

**Correcção aplicada directamente na `main`**
- As verificações de limiar em memória só são aplicadas fora de produção.
- Em produção, os pedidos protegidos dependem exclusivamente do Redis; se não estiver configurado ou falhar, respondem 503.
- O teste de regressão já existente cobre a transição de ambiente e exige que o Redis seja consultado.

**Commit**
- `521c714` — ignorar contadores locais no rate limit de produção.

**Validação**
- CI no commit anterior: backend lint passou, mas os testes unitários falharam exactamente no cenário descrito; build e E2E foram saltados por dependência desse job.
- Documentação, frontend lint/typecheck/Vitest e CodeQL passaram; o build frontend ainda estava em execução.
- A nova execução da CI foi iniciada com a correcção; aguardar os resultados antes de fechar T42.
- Não foi feito deploy.

---

## 2026-11-17 — T43: completar identificação e metadados das operações de saldo

**Feito directamente na `main`**
- As operações de carregamento, desconto, estorno, transferência, extensão, desarquivamento e notificação passam a definir explicitamente o `entityId` real do `BalanceEntity`, em vez de deixar o interceptor inferir o ID do utilizador a partir do URL.
- Carregamentos e descontos registam montante e método/descrição; estornos registam movimento original, montante original, valor já estornado, montante deste estorno e se o movimento fica totalmente estornado.
- Transferências registam os IDs dos saldos de origem e destino, os dois eventos e o montante. O registo principal fica associado ao saldo de origem e ao evento de destino; a visibilidade bilateral para tesoureiros dos dois eventos continua por resolver.
- Replays idempotentes de carregamento, desconto, estorno e transferência também produzem metadados de auditoria, sem repetir a mutação financeira.
- Corrigida uma duplicação acidental do callback de auditoria no replay de carregamento antes de prosseguir.

**Testes actualizados**
- Testes de BalanceService validam entityId e metadados de carregamento, desconto, estorno, transferência, extensão, desarquivamento e notificação.
- Testes de OrderService validam snapshots financeiros de cancelamento e transição de estado.
- A suite completa ainda não foi confirmada após estas alterações.

**Commits**
- `6c45cb9` — identificar entidades e metadados das operações de saldo.
- `f3da54d` — testes de auditoria para operações de saldo.
- `86e2d53` — corrigir callback duplicado e cobrir replay de estorno.
- Este registo e a actualização do TODO ficam no commit seguinte.

**Validação**
- CI de pushes anteriores foi cancelada devido a novos pushes enquanto o workflow estava em execução (`concurrency.cancel-in-progress`); não é uma falha de código.
- A próxima validação será feita após terminar este lote, sem novos commits intermédios.
- Vercel continua a reportar apenas limite diário de deployments; não foi feito deploy.

---

## 2026-11-17 — T43: enriquecer auditoria de cancelamentos de pedidos

**Feito directamente na `main`**
- Criado snapshot financeiro reutilizável do pedido com estado, total, saldo utilizado, método de pagamento e ID do saldo associado.
- Cancelamento directo e transição para `cancelled` registam agora o snapshot anterior completo, o evento e metadados sobre a transição, processamento de reposição de stock e montante de reembolso previsto.
- Os valores monetários são normalizados com `centavos()`.
- Testes unitários de `OrderService` actualizados para provar o conteúdo dos snapshots.

**Âmbito ainda por rever**
- Confirmar os snapshots de carregamento, desconto, estorno parcial/total, transferência, extensão/arquivo de saldo e abertura/fecho de caixa.
- Rever operações administrativas de evento, catálogo, utilizadores e memberships.
- Confirmar actor, eventId e entityId em cada rota e garantir que falhas na persistência da auditoria são observáveis sem expor dados sensíveis.
- Avaliar a necessidade de outbox transaccional para garantir audit trail financeiro mesmo em falha de persistência; não alterar sem desenhar e testar a atomicidade.

**Commits**
- `37c4b7b` — incluir impacto financeiro no cancelamento de pedidos.
- `f6c1f00` — clarificar metadados de reposição de stock.
- `c221718` — testes dos snapshots financeiros.
- `8265f6f` — completar fixture do teste de cancelamento.

**Validação**
- Alterações e testes estão na `main`; execução automática ainda não confirmada.
- Os estados dos checks visíveis continuam a reportar apenas falhas Vercel por limite diário de deployments; não há evidência de execução GitHub Actions para estes commits.
- Não foi feito deploy nem alteração à base de dados.

---

## 2026-11-17 — T42: rate limiting fail-closed em produção e health checks

**Feito directamente na `main`**
- O rate limit global da API já não recorre ao contador local quando `NODE_ENV=production` e o Redis não está configurado.
- Se o Redis estiver configurado mas o incremento atómico falhar, o pedido recebe `503 Service Unavailable` e `Retry-After: 30`; o controller não é executado.
- O login mantém a mesma política fail-closed (configuração ausente ou indisponibilidade Redis).
- Os endpoints `/api/health`, `/api/health/ready` e `/api/health/live` ficam fora do rate limiter para permitir monitorização e recuperação.
- A readiness exige agora Redis saudável em produção; em desenvolvimento/testes, Redis desactivado continua permitido.
- Logs de falha dos middlewares usam apenas o nome da classe da excepção, não a mensagem potencialmente sensível.

**Testes acrescentados/actualizados**
- Rate limit geral: Redis ausente, Redis indisponível e bypass dos três health endpoints.
- Readiness: Redis ausente em produção (503) e Redis opcional em desenvolvimento.
- Mantidos os testes de concorrência e fallback local fora de produção.

**Decisão operacional**
- Em produção, Redis passa a ser dependência obrigatória da API. É uma escolha fail-closed para evitar que o limite efectivo se multiplique por instância.
- Antes de publicar, garantir `REDIS_URL` configurado e Redis acessível; caso contrário a API ficará deliberadamente indisponível (503) e readiness ficará unhealthy.
- O middleware global ainda não tem métricas/alertas próprios; observabilidade permanece no âmbito de T42/T52.

**Commits**
- `a70561d` — rate limit distribuído obrigatório em produção.
- `3505068` — testes de fail-closed e health bypass.
- `922ce76` — readiness exige Redis em produção.
- `75200d2` — testes de readiness.
- `19ff25e` — correcção da expressão de health endpoints.
- Actualização do TODO registada neste commit.

**Validação**
- Alterações de código e testes estão na `main`.
- Ainda não foi possível confirmar a execução/passagem dos workflows GitHub Actions neste ponto.
- Vercel permanece independente e sujeito ao limite diário de deployments; nenhum deployment foi considerado concluído.
- Sem alterações de schema, migrations ou dados.

---

## 2026-11-17 — T42: falha fechada do rate limit de login em produção

**Feito directamente na `main`**
- O middleware de login deixa de usar um contador em memória quando `NODE_ENV=production` e o Redis não está configurado.
- Se o Redis estiver configurado mas falhar durante a reserva da tentativa, o endpoint de login responde `503 Service Unavailable`, com `Retry-After: 30`, sem chamar o controller.
- Fora de produção mantém-se o fallback local para desenvolvimento e testes.
- Os logs do caminho de falha deixam de incluir a mensagem arbitrária da excepção Redis.
- Adicionados testes unitários para Redis não configurado e Redis indisponível em produção; o estado do mock é reposto entre testes.

**Decisão**
- O bloqueio é específico do login: falhar fechado em todo o middleware global poderia indisponibilizar a aplicação inteira numa falha Redis. O rate limit geral mantém o fallback local como protecção degradada, que não é global entre réplicas.
- T42 continua em curso até validar os gates e decidir a política do rate limit global, métricas/alertas e comportamento de health/readiness.

**Commits**
- `07a060a` — exigir Redis disponível para rate limit de login em produção.
- `eebca6f` — testes para falha fechada de login.
- `a51da43` — isolamento do estado Redis entre testes.
- Actualização do TODO em curso.

**Validação**
- Ainda pendente: CI automático da `main` após os commits.
- Vercel pode continuar a reportar limite diário de deployments; isso não valida nem invalida os testes GitHub Actions.
- Não foi executado deploy nem alterada a base de dados.

---

## 2026-11-17 — Governação de segurança do repositório (T39)

**Feito na branch `codex/autonomous-hardening-2026-11`**
- Criado `SECURITY.md` com divulgação responsável via GitHub Security Advisory privada, âmbito e informação segura a incluir.
- Criado `.github/dependabot.yml` para npm (workspaces/lockfile raiz) e GitHub Actions, com actualização semanal.
- Criado workflow `.github/workflows/codeql.yml` para análise JavaScript/TypeScript em push, PR, agenda semanal e execução manual.
- Workflow CI principal passa a declarar `permissions: contents: read` por omissão.
- Reescrito `CONTRIBUTING.md`: instalação única na raiz via `npm ci`, build shared, typecheck/testes por workspace, E2E apenas contra BD local descartável e aviso sobre dinheiro/idempotência.
- Actualizado `AUDIT.md`, `PLAN.md` e `TODO.md`.

**Validação**
- CodeQL, Gitleaks e auditoria de dependências passaram no CI da PR #167.
- A política de divulgação, permissões mínimas CI e workflow CodeQL estão presentes em `main`; Dependabot está configurado para execução semanal. A primeira execução automática do Dependabot depende do agendamento.
- Os comandos documentados para E2E mantêm a barreira `E2E_ALLOW_SCHEMA_RESET=true`, host loopback e sufixo de BD descartável.

---

# SenhasFestas — Progresso

## 2026-11-17 — Arquivo automático de saldos sob concorrência (T41)

**Objectivo**: impedir que o cron de arquivo grave estado desactualizado sobre saldos alterados em paralelo por extensões, estornos ou transferências.

**Integrado na `main` pela PR #166** (merge commit `2e62722577bbf133686291b8c4006273cf79f403`)
- A consulta inicial recolhe apenas os IDs candidatos.
- Cada saldo é relido dentro de uma transacção e bloqueado com `FOR UPDATE`, limitando o lock à tabela/alias `saldo` para não bloquear a relação opcional `event`.
- A decisão final revalida o saldo actual, o prazo efectivo (incluindo `extendedUntil`), `archivedAt` e `deletedAt`.
- Testes unitários cobrem o lock, o arquivamento, o soft-delete e uma extensão concorrente após a descoberta do candidato.
- Teste E2E PostgreSQL executa o serviço real e valida o lock SQL e as duas transições.

**Validação**
- CI da PR #166 passou: backend lint, Vitest, build e PostgreSQL E2E; frontend lint, typecheck, Vitest e build; Browser E2E; documentação; Gitleaks; auditoria de dependências; regressão PWA; CodeQL.
- Vercel não criou deployments devido ao limite diário `api-deployments-free-per-day`; sem deploy confirmado.
- Sem alteração de schema/migrations ou dados de produção.

---

## 2026-11-17 — Redacção de segredos na auditoria (T40)

**Objectivo**: impedir que respostas de autenticação ou snapshots administrativos persistam credenciais no histórico de auditoria.

**Integrado na `main` pela PR #163** (`1319615e848c6e153282f7912d883f2a28a1cc5d`; correcção JWT/Bearer em `c45aa02648b1e976aa40af3d82416bcd1a29e829`)
- Sanitização recursiva, sem mutação da resposta HTTP, aplicada aos snapshots `before` e `after` e aos `details`.
- Campos com nomes relacionados com password, token, secret, authorization, cookie, API key, private key e credential são substituídos por `[REDACTED]`.
- Strings Bearer e JWT em campos textuais são mascaradas.
- Mensagens brutas de erro deixam de ser persistidas; mantém-se apenas o nome da classe de erro.
- Testes de regressão para login, refresh, segredos aninhados, JWT/Bearer e erros com credenciais.

**Validação**
- A validação da PR #164 executou com sucesso backend (lint, testes, build e E2E), frontend (lint, typecheck, Vitest e build), Browser E2E, documentação, Security e CodeQL.
- O teste JWT/Bearer foi alinhado com o resultado correcto `Bearer [JWT REDACTED]`; a verificação continua a confirmar que o JWT original não é persistido.
- Vercel reportou bloqueio de quota diária (`api-deployments-free-per-day`); não há confirmação de deploy.
- Sem alterações à base de dados ou migrations.

---


> Log de sessões. Mais recente no topo.
> Actualizar no fim de cada batch.

## Como usar

- Cada entrada regista: **objectivo**, **feito**, **decisões**, **commits**,
  **gates**, **pendente**.
- Não duplicar aqui o que está no `PLAN.md` (roadmap) ou `REVIEW.md` (critérios).
- Registar decisões que não são óbvias no código — as que um leitor futuro não
  conseguiria inferir.

---

## 2026-11-17 — Hardening de rate limit e segurança dos E2E (T36/T37)

**Objectivo**: fechar duas falhas de segurança identificadas no último estado do repositório: rate limit que podia falhar aberto com Redis indisponível e testes E2E capazes de executar operações destrutivas numa BD remota.

**Feito na branch `codex/autonomous-hardening-2026-11`**
- Redis: adicionados `getStrict` e `incrementWithTtlStrict`; as APIs tolerantes existentes mantêm o comportamento de degradação para consumidores não críticos.
- Rate limit global: passa a usar o incremento estrito; qualquer falha Redis segue para o contador local.
- Rate limit de login: usa leitura/incremento estritos; falhas Redis são contabilizadas localmente, incluindo falha ocorrida depois de a resposta 401 ser enviada. O contador local continua a ser verificado após recuperação do Redis.
- E2E: criado `backend/test/e2e-database-safety.ts`; exige `E2E_ALLOW_SCHEMA_RESET=true`, host loopback e base de dados com sufixo `_test` ou `_e2e`. O helper também respeita `DB_SSL` e `sslmode`.
- Os specs `app.e2e-spec.ts` e `rate-limit.e2e-spec.ts` validam o destino antes de inicializar a aplicação; o CI declara explicitamente o opt-in nos jobs E2E.
- Adicionados testes unitários para indisponibilidade Redis, fallback local e bloqueio de destinos E2E remotos/não descartáveis.

**Validação**
- CI da PR #167 passou: lint, Vitest, build e PostgreSQL E2E do backend; lint, typecheck, Vitest e build do frontend; Browser E2E; documentação; Gitleaks; auditoria de dependências; regressão PWA e CodeQL.
- O job PostgreSQL E2E executou com Postgres/Redis de serviço e o helper manteve a barreira de host loopback, nome descartável e opt-in.
- T36/T37 ficam concluídas. Limitação conhecida: o fallback local de rate limit é por processo; Redis continua necessário para limite global em múltiplas réplicas.
- Sem testes destrutivos contra bases de dados remotas.

---

## 2026-11-17 — Auditoria técnica e hardening PWA (T38)

**Objectivo**: concluir a revisão estática das 10 áreas pedidas e corrigir um risco de privacidade no Service Worker, além de alinhar a documentação com o comportamento real.

**Feito na branch `codex/autonomous-hardening-2026-11`**
- Criado `AUDIT.md` com arquitectura, segurança, dados, testes, performance, CI/CD, documentação, PWA e roadmap priorizado.
- Corrigido README: Next.js 15 e descrição honesta do modo offline (fallback PWA/cache estático; não há fila transaccional).
- Service Worker: deixa de persistir respostas de navegação autenticada e deixa de interceptar RSC/HTML dinâmico. Mantém cache de assets estáticos explicitamente permitidos e página offline precacheada. A cache passou de v4 para v5 para apagar dados privados antigos que pudessem já estar armazenados.
- Página `/offline`: deixa claro que pedidos/pagamentos/alterações não são enfileirados nem sincronizados automaticamente; recomenda verificar o estado antes de repetir uma operação.
- Adicionado teste de regressão `frontend/src/lib/service-worker-cache.test.ts`.
- CI: o job frontend passa a executar `npm test` entre typecheck e build; anteriormente o workflow não executava a suite Vitest do frontend.
- T38/D19 registado no plano e TODO.

**Validação**
- A regressão `service-worker-cache.test.ts` passou no workflow Security; a suite Vitest do frontend passou no job frontend da PR #167.
- Backend, Browser E2E, Security e CodeQL também passaram na validação do HEAD.
- Não foi executado teste destrutivo contra BD de produção.
- A fila offline transaccional continua fora do âmbito e não deve ser anunciada como funcional.

**Decisão**
- Não implementar ainda fila offline de pedidos/pagamentos: falta idempotência de servidor e reconciliação. Repetir POST de dinheiro/stock sem estas garantias pode duplicar movimentos.

---

## 2026-10-22 — Corrigir o que o CI real revelou (T31/T32/T33)

**Objectivo**: corrigir as três causas que o primeiro CI real deixou veridas
(`T31` ts-node, `T32` 429 nos e2e, `T33` `access_code` duplicado) e fazer **um
único** push com o lote todo (6 commits de docs + 5 de correcção), autorizado
pelo utilizador.

**Feito**
- **T31 — `ts-node`** (commits `f62d71b`, `e790d65`): o `ts-node` passou a
  `devDependencies` da raiz (`~10.9.2`) → hoisted para `node_modules/ts-node` e
  o `require('ts-node')` do CLI do TypeORM resolve
  (`require.resolve('ts-node', {paths:['node_modules/typeorm']})` →
  `node_modules/ts-node/dist/index.js`). O diff do lock são 2 entradas novas
  (mais o hoisting de `arg`).
  **No caminho apurou-se um segundo bug, pré-existente ao `#13`**: o glob
  `migrations: ['*.ts']` (desde `679f83d`) apanhava também o `index.spec.ts` da
  pasta das migrations e o import de `vitest` rebentava em CommonJS
  (`Vitest cannot be imported in a CommonJS module using require()`). Estava
  mascarado porque o CLI morria antes, no `require('ts-node')`. O glob passou a
  `[0-9]*.ts` (só `<timestamp>-<Nome>.ts`); em runtime as migrations vêm do
  registry estático, não do glob.
  `migration:run` local → **exit 0** ("No migrations are pending"), ou seja o CLI
  carrega, o glob está certo e a BD responde.
- **T32 — 429 nos e2e** (commits `aae5cae`, `bdce67a`): a causa era o teste de
  429 dentro de `app.e2e-spec.ts` consumir o orçamento por IP (5) que os testes
  de sessão partilhavam. `RATE_LIMIT_MAX` do job `backend` → 1000 (igual ao
  `browser-e2e`); o 429 passou para um spec próprio
  (`backend/test/rate-limit.e2e-spec.ts`, limite 3, Redis desligado de
  propósito para a contagem ser por instância e determinista) — **passa localmente
  (2/2)**. O `fileParallelism: false` na config e2e: os ficheiros e2e partilham a
  BD e um deles faz `DROP SCHEMA public CASCADE`.
- **T33 — `access_code`** (commit `7d82b38`): `criarUtilizadorTeste` passou a um
  contador por ficheiro (`100001`, `100002`, ...). O `'123456'` que ficou no
  repositório só vive em mocks/fixtures unitárias e na lista de senhas fracas do
  bootstrap — nenhum chega à BD.
- **Duas descobertas novas** (registadas como `T36`/`T37` + `D17`/`D18`):
  1. o rate limit **falha aberto** quando o Redis está configurado mas
     inacessível (`incrementWithTtl` devolve `null` → contador 0 → o pedido
     passa sem contar e sem limite). O comentário no código promete fail-closed;
  2. o pré-voo do e2e **não garante que a BD é local**: com o `.env` apontado
     para o Neon, correr `npm run test:e2e` local apagaria o schema remoto.

**Decisões tomadas**
- **O `ts-node` vai na raiz**, não se mexe no script `migration:run` nem se
  remove o `ts-node` do `backend/package.json`: o CLI vive na raiz e o
  `require` não desce a `backend/node_modules/`.
- **O 429 passa a ter spec próprio**, com o Redis desligado: o contador do Redis
  é partilhado por IP entre ficheiros e o TTL de 60s sobrevive ao ficheiro de
  teste — com Redis o resultado dependeria da ordem de execução. O caminho com
  Redis continua coberto pelo unitário de `audit.middleware.spec.ts`.
- **O e2e completo não correu localmente**: não há Postgres local (nem Docker) e
  o `.env` aponta para o Neon — o spec faz `DROP SCHEMA public CASCADE`, logo
  correr contra a BD remota apagaria o schema. A prova do `access_code` foi
  feita ao nível da constraint, numa **tabela TEMP** (rollback): código fixo
  duplicado → `23505 duplicate key value violates unique constraint`; dois
  códigos do contador → OK. Nada foi escrito no schema real.

**Commits**
- `f62d71b` fix(backend): ts-node na raiz para o CLI do TypeORM resolver
- `e790d65` fix(backend): o glob das migrations nao pode apanhar o index.spec.ts
- `aae5cae` ci: elevar o RATE_LIMIT_MAX do job backend e isolar os testes de sessao do rate limit
- `bdce67a` test(backend): cobrir o 429 num spec proprio
- `7d82b38` test(backend): access_code unico em criarUtilizadorTeste

**Gates**
- Backend: `tsc` 0, `vitest` 489/489, `build` 0, `lint` 0 (4 warnings
  pré-existentes), `npm ci --dry-run` (raiz) 0, YAML do `ci.yml` válido
  (`js-yaml`), spec novo do rate limit 2/2 em execução real
- Frontend: sem alterações neste lote — gates não repetidos

**Pendente**
- `T34` — token da CLI Vercel inválido (`invalidToken`): re-login.
- `T35` — apagar a tag `archive/pre-t17` a partir de 2026-10-29.
- `T36` — o rate limit falha aberto quando o Redis está inacessível.
- `T37` — o pré-voo do e2e não garante BD local (risco de apagar o schema remoto).
- Build Docker ainda por verificar (sem Docker no ambiente).
- O resultado do run do CI deste push fica por verificar no GitHub (este commit
  é o próprio push do lote).

---

## 2026-10-22 — Verificação do primeiro CI real e do deploy Vercel

**Objectivo**: correr a sério o CI e o deploy de `fedc1fb` (primeiro push da série
do `#13`), verificar o que passou e o que falhou, e fechar o housekeeping do lote
(`.npmrc` legado, contagem de commits no `TODO.md`, regra de revisão).

**Feito**
- **CI real** — run `39658459926` (sha `fedc1fb`, 88 s): `Frontend` ✅ (lint +
  typecheck + build), `Documentação` ✅, `Backend` ❌ (e2e), `Browser E2E` ❌
  (migrações), `Deploy` ⏭ `skipped` — a produção **não** foi tocada por este push.
- **Causa do `browser-e2e`**: `Cannot find module 'ts-node'` nas migrações. Com as
  workspaces o `typeorm` passou para a raiz (`node_modules/typeorm/cli-ts-node-commonjs.js`)
  e o `ts-node` ficou aninhado em `backend/node_modules/` — o `require('ts-node')`
  do CLI do TypeORM não resolve. **Regressão do `#13`** (antes o CI instalava
  `npm ci` dentro de `backend/`, com `typeorm` e `ts-node` lado a lado).
  Reproduzido localmente. Fica como `D16` (dívida) + `T31` (tarefa).
- **Causa do `backend`**: 3 testes de sessão de `backend/test/app.e2e-spec.ts` com
  `expected 200, got 429 "Too Many Requests"` (`RATE_LIMIT_MAX: 5`, valor herdado
  de `5fbe7df` — **pré-existente**) e uma colisão `IDX_users_access_code`
  (`criarUtilizadorTeste` insere sempre `'123456'`). Tarefas `T32` e `T33`.
- **Vercel** — os dois deployments de `fedc1fb` (`senhas-festas` e
  `senhasfestas-api`) acabaram `success`. `https://senhas-festas-ten.vercel.app/auth/login`
  → 200, `/admin` → 307 → `/auth/login?from=%2Fadmin`,
  `https://senhasfestas-api.vercel.app/api/health` → 200 `{"status":"ok",...}`,
  crons → 403 sem o segredo, CSP/HSTS/`X-Frame-Options` presentes. O `T18` fecha
  com esta prova.
- **`backend/.npmrc` removido** (`legacy-peer-deps=true`): o ficheiro já era
  **inerte** — o npm avisava `ignoring workspace config` e resolve sempre o
  workspace da raiz, mesmo a partir de `backend/`. Era uma promessa falsa.
- **`TODO.md`** — contagem do push corrigida (**34**, não 33 — `git rev-list --count
  4dc6b56..fedc1fb`), `T8` sem ambiguidade, `T11` com "prova local OK; build Docker
  a verificar", e nota a dizer que o resumo anterior dizia "T18/T8" — era **T18/T11**.
- **`REVIEW.md`** — regra de verificação: reproduzir com `grep`/`cat` antes de
  afirmar; se não reproduz, dizer "não reproduz"; o output do `edit` é old+new.
- `backup/pre-t17` (`ca133e8`) passou a tag `archive/pre-t17`; o branch foi apagado.

**Decisões tomadas**
- **Não corrigir o CI "no calor"**: o `ts-node` implica mexer no manifesto da raiz
  e no lockfile — é tarefa própria (`T31`), não uma linha dentro da verificação.
- **O `backend/.npmrc` não era o que parecia**: a hipótese "o `npm ci` dentro de
  `backend/` criaria um lock divergente" **não se reproduz** — o npm sobe ao
  workspace da raiz. O ficheiro removia-se na mesma, por ser inerte e enganador.

**Commits**
- `d658216` docs: registar o primeiro CI real e abrir as tarefas do que falhou
- `7ba4dec` docs: fechar o T18 com a verificacao do deploy Vercel de fedc1fb
- `1124941` chore(backend): remover o .npmrc legado (legacy-peer-deps era inerte)
- `8874875` docs: corrigir a contagem de commits e as linhas T8/T11 no TODO
- `a01646e` docs(review): regra de reproduzir antes de afirmar

**Gates**
- Backend: `tsc` 0, `vitest` 489/489, `build` 0, `lint` 0 (4 warnings pré-existentes)
- Frontend: `tsc` 0, `typecheck` 0, `vitest` 297/297, `build` 0, `lint` limpo

**Pendente**
- `T31` (ts-node — bloqueia o `deploy`), `T32` (429), `T33` (`access_code`).
- `T34` — o token da CLI Vercel está inválido (`invalidToken`): re-login.
- `T35` — apagar a tag `archive/pre-t17` a partir de 2026-10-29.
- Build Docker ainda por verificar (sem Docker no ambiente).

---

## 2026-10-21 — Pacote partilhado `@senhasfestas/shared` (dívida #13)

**Objectivo**: `TipoAlteracaoPlanta` e as strings de protocolo estavam duplicados
entre o gateway do backend e os hooks do frontend — uma divergência (`'joinEventPlanta'`
vs `'joinPlanta'`) só aparecia em runtime. Extrair para um pacote partilhado e
adaptar CI, deploy e Docker ao monorepo npm workspaces.

**Feito**
- `packages/shared`: workspace com `TipoAlteracaoPlanta`, `CANAIS_REALTIME`,
  `EVENTOS_SOCKET`, `MENSAGENS_ENTRADA`, `roomEvento` e `roomPlanta`. Compila para
  CJS + `.d.ts` (o backend é CommonJS, o frontend faz bundle).
- Backend (`order.gateway.ts`) e frontend (`planta.ts`, `use-order-socket.ts`,
  `use-planta-socket.ts`) passam a consumir o pacote. A API pública de
  `useOrderSocket(refetch, eventId)` **não mudou** — o rename `onMessage` foi só
  interno ao `criarSocketAutenticado` (verificado nos 3 callers).
- Raiz do repositório passou a ser o único sítio com lockfile e manifesto de
  workspaces. `backend/package-lock.json` (stale, pré-workspaces) removido do índice.
- CI, `deploy.sh` e `docker-compose.yml` instalam/buildam pela raiz; `next.config.js`
  ganhou `outputFileTracingRoot` (raiz do repo).
- `scripts/build-shared.js` (postinstall) compila o pacote quando há compilador.

**Decisões**
- **CJS + `.d.ts` em vez de ESM**: uma só forma de distribuição serve o backend
  (CommonJS, não transpila nada fora de `src/`) e o frontend (`moduleResolution:
  bundler`). O `package.json` do shared declara `main`/`types` em `dist`.
- **TypeScript unificado na raiz (5.7.3)**: havia 4 cópias em 3 versões (6.0.3, 5.9.3,
  5.7.3, 5.7.3). O `@nestjs/schematics` exige `typescript >= 6.0.0` como peer, o que
  ocupava a raiz com a 6.0.3 — resolvido com um `overrides` que o alinha na 5.7.3. O
  `postinstall` compila o pacote só se houver compilador (em `--omit=dev` não há, e o
  runtime recebe o `dist` do builder).
- **Docker**: o runtime do backend faz `npm ci --omit=dev`, logo não pode compilar o
  pacote — o `packages/shared/dist` é copiado do builder. O
  `node_modules/@senhasfestas/shared` é um symlink para `packages/shared`: copiar o
  symlink como directório deixava o `require` sem ficheiro de entrada.
- **`outputFileTracingRoot` na raiz do repo**: o standalone passa a espelhar o
  monorepo — o entrypoint é `frontend/server.js`, e `public`/`.next/static` ficam em
  `frontend/`.

**Commits**
- `259ed29` feat(shared): pacote @senhasfestas/shared com contrato de realtime
- `43edff6` refactor(backend): consumir @senhasfestas/shared no gateway
- `cbbef47` refactor(frontend): consumir @senhasfestas/shared nos hooks de socket
- `432a9b1` chore(build): alinhar CI, deploy e Vercel com as workspaces na raiz
- `4565805` build(docker): Dockerfiles com o layout do monorepo
- `319ba16` ci: validar chaves únicas nos documentos
- `HEAD` docs: registar a dívida D13 e actualizar o TODO

**Gates**
- Backend: `tsc` limpo · vitest **489/489** · build OK · lint 4 warnings pré-existentes
- Frontend: `tsc` limpo · vitest **297/297** (15 ficheiros) · build OK · lint limpo
- `npm ci --dry-run` na raiz: exit 0 (e em **cada** commit da série — a série foi
  reescrita para que manifestos e lockfile batam certo em todos)
- Layout do runner replicado localmente (`node frontend/server.js`): `/auth/login` **200**,
  `public` **200**, `/_next/static` **200** — processo terminado e temporários removidos
- Layout do runtime do backend replicado: symlink + `packages/shared/dist` resolvem
  (`roomPlanta('evt-1')` → `event:evt-1:planta`)

**Pendente**
- **`docker build` a verificar** — não há Docker neste ambiente. O layout foi
  replicado e arrancado localmente, mas o build da imagem não correu.
- Push de `main` (T5) continua a exigir autorização explícita.
- Configuração do projecto Vercel (root directory, build command) vive no dashboard —
  não verificável a partir do repositório. O build serverless já não depende do
  `postinstall`: `backend/build.vercel.mjs` corre `npm run build:shared` antes do
  `nest build` (verificado: o bundle esbuild inclui `order:updates`, `planta:updates`,
  `joinEvent`, `joinEventPlanta`, `plantaUpdated`, `orderUpdated`).
- `nest g` não foi exercitado depois do `overrides` do TypeScript (o peer
  `typescript >= 6.0.0` do `@nestjs/schematics` fica violado em declarado).

---

## 2026-10-21 — Revisão final: docs validados, histórico reescrito (bisectável)

**Objectivo**: fechar os pontos da revisão que ficaram por resolver — a
validação automática dos documentos, a coerência manifestos/lockfile em cada
commit, e o build Vercel do pacote partilhado.

**Feito**
- `scripts/verificar-docs.js` + `npm run verify:docs`: chaves únicas na tabela de
  dívida do `PLAN.md`, itens únicos na tabela do `TODO.md` e headings `## ` únicos no
  `PROGRESS.md`. Sai com 1 e a listar o problema (provado: injectar uma linha
  duplicada no `TODO.md` faz o script falhar com a linha exacta). Job novo
  `docs` no `ci.yml`; o `deploy` passou a depender dele.
- **Histórico reescrito** (6 → 7 commits, todos locais): o lockfile da raiz
  antecipava a dependência que só aparecia nos manifests de commits posteriores.
  Agora o commit do pacote partilhado traz já `backend/package.json` e
  `frontend/package.json` com `@senhasfestas/shared: "*"`, e os commits seguintes
  são só de código — em cada commit o manifesto casa com o lock. A série antiga
  ficou em `backup/pre-t17` (nunca foi para o remoto).
- `backend/build.vercel.mjs` passou a correr `npm run build:shared` antes do
  `nest build`: o bundle serverless embute o gateway, que importa o pacote
  partilhado, e não se pode depender do `postinstall` para o `dist` existir.
- `PLAN.md` e `TODO.md` distinguem `D<n>` (dívida técnica) de `R<n>` (item do
  roadmap) — o `D13` e o `R13` não são o mesmo item. A contagem de commits
  pendentes no `TODO.md` foi corrigida.

**Verificado**
- As duas alleged duplicações da revisão **não se reproduzem**: o `PLAN.md` tem
  uma só linha `| 13 |` (a resolvida) e o `TODO.md` uma só linha `T5`. O que
  estava errado era a contagem de commits (28 em vez de 29).
- `npm ci --dry-run` sai 0 em cada commit da série.
- O bundle esbuild do backend inclui as constantes do pacote partilhado.

**Pendente**
- `docker build` (sem Docker), execução real do `ci.yml` (depende de push),
  configuração do projecto Vercel (dashboard).

---

## 2026-10-21 — Revisão final (2.ª ronda): provas, decisão do `overrides`, typecheck do frontend

**Objectivo**: fechar os pontos que a revisão de código deixou em aberto —
`T6`/`T7` sem prova, o `overrides` do TypeScript nunca decidido, a ausência de
`typecheck` no frontend e a bisectabilidade da série do `#13`.

**Feito**
- **`T6`/`T7` — a alegação "sem prova no DOM" não se reproduz.** A prova existe:
  `PROGRESS.md` 2026-10-20 regista o login real (200, cookies `sf_token`/`sf_refresh`
  httpOnly, `localStorage.user`, `/admin` persistente após reload) e o E2E de dois
  contextos (mesa de A visível no DOM de B sem reload, em 2878 ms, banner "mudou
  noutro dispositivo" com a edição local intacta). O `T7` tem até spec commitada
  (`frontend/e2e/planta-realtime.spec.ts`) a correr no job `browser-e2e` do CI. O
  que faltava era a *âncora* da prova na nota do item — corrigida no `TODO.md`,
  com a nota explícita de que a revisão partiu de um falso positivo.
- **`overrides` do TypeScript — decidido: manter.** `npx nest g resource tmpProbe
  --dry-run` sai **0** (anuncia os 9 ficheiros, não escreve nada). E a violação do
  peer `typescript >= 6.0.0` do `@nestjs/schematics@12` **não é do `overrides`**:
  re-resolvendo o lockfile *sem* o `overrides` obtém-se uma árvore **idêntica**
  (TypeScript 5.7.3 na raiz, schematic dedupeado, zero entradas diferentes no
  lock) e o npm também não trava. O `overrides` explicita a resolução e torna-a
  independente das heurísticas de peer do npm. Aceitar TypeScript 6 na raiz
  mudaria o compilador de todo o projecto — não é o que a remoção faria.
- **`typecheck` no frontend**: o script `typecheck` (`tsc --noEmit -p tsconfig.json`)
  existia no backend e não no frontend — o gate era manual. Adicionado ao
  `frontend/package.json` e como step explícito no job `frontend` do CI.
- **Bisectabilidade da série `#13` provada até ao build**: `npm ci` +
  `npm run build:shared` + `nest build` + `next build` + vitest (backend **489/489**,
  frontend **297/297**) em worktrees isolados de `259ed29`, `43edff6` e `cbbef47` —
  os três commits onde o código muda. Os commits seguintes (`432a9b1`, `4565805`,
  `319ba16`, `29b328e`) **não tocam nenhum input de build** (`backend/src`,
  `frontend/src`, `next.config.js`, `packages/`, lockfile): o único delta de
  manifesto é `+1` linha de script na raiz, e o `backend/build.vercel.mjs` não
  entra no `nest build`. O resultado é herdado de `cbbef47`, por inputs
  idênticos.

**Verificado**
- `npm run verify:docs` verde; YAML do `ci.yml` válido (5 jobs);
  `npm run typecheck` exit 0 no frontend e no backend.
- Worktrees e temporários removidos; `git status --short` vazio.

**Pendente**
- `docker build` (sem Docker), execução real do `ci.yml` (depende de push),
  configuração do projecto Vercel (dashboard), push de `main` (T5).

---

## 2026-10-21 — Cron externo de limpeza de tokens (`/api/cron/cleanup-tokens`)

**Objectivo**: o `@Cron cleanupExpiredTokens` (3AM) não dispara em serverless — havia
322 tokens expirados e 187 revogados >30d por apagar. Fechar a via de limpeza onde a
app realmente corre (Vercel).

**Feito**
- `CronController`: novos `GET`/`POST /api/cron/cleanup-tokens` que chamam
  `AuthService.cleanupExpiredTokens()`, com o mesmo gating `CRON_SECRET`
  (`Authorization: Bearer` do Vercel ou `x-cron-secret` manual).
- `CronModule` importa `AuthModule` (`AuthService` já era exportado; sem ciclo — o
  `AuthModule` não importa o `CronModule`).
- `vercel.json`: entrou `/api/cron/cleanup-tokens` → `0 3 * * *`.
- `cron.controller.spec.ts` (novo, 7 testes): recusa sem `CRON_SECRET`/segredo errado,
  aceita Bearer e `x-cron-secret`, devolve contagem, zero sem falhar, e **verifica
  antes de agir** (não chama o serviço se não autorizado).

**Decisões**
- **Só a via HTTP, sem duplicar o `@Cron`**: mantém-se o `@Cron` para o deploy por
  processo (`main.ts`), o endpoint cobre serverless. Os dois convergem no mesmo
  `AuthService.cleanupExpiredTokens()` — uma só implementação.
- **Reutilizar o padrão existente** (`close-events`/`archive-balances`) em vez de
  inventar outro mecanismo; o `assertAutorizado`/`safeEqual` são partilhados.

**Gates (backend)**: `tsc` limpo · vitest **489/489** (+7) · build OK · lint 4
warnings pré-existentes (nenhum novo). **Verificado em boot real** (`:3011`):
`CronModule dependencies initialized`, rotas `cleanup-tokens` GET/POST mapeadas,
`GET` sem segredo → **403** (não 404).

**Commit**: `feat(cron): endpoint /api/cron/cleanup-tokens para limpeza em serverless`.

**Pendente**: T10 (push de `main`, autorização).

---

## 2026-10-21 — Dívida #14: indicador de realtime na planta

**Objectivo**: paridade com o `useOrderSocket` — expor o `status` da ligação de
planta para um badge, em vez de o utilizador só descobrir o realtime em baixo pelo
409.

**Feito**
- `use-planta-socket.ts` devolve `{ status: OrderSocketStatus }`.
- `criarSocketAutenticado` (em `use-order-socket.ts`) generalizado com
  `roomEvent`/`mensagem`/`onMessage` — deixa de ser específico de pedidos e passa a
  ser o motor dos dois hooks (uma só implementação de reconexão/re-auth). `onMessage`
  recebe o payload; a validação (`plantaId` string) fica no `usePlantaSocket`.
- `admin/page.tsx` (tab da planta): badge de realtime junto à contagem de mesas —
  verde "Realtime ligado" / âmbar "a reconectar…" / vermelho "Sem realtime"; oculto
  quando `disabled` (sem evento ou sem `NEXT_PUBLIC_WS_URL`).
- Testes: `use-planta-socket.test.tsx` +2 (`disabled`→`connected`; `disconnect`→
  `reconnecting`); `use-order-socket.test.ts` adaptado ao novo `onMessage`.

**Decisões**
- **Reutilizar o motor em vez de duplicar**: a lógica de reconexão infinita,
  `connect_error`→refresh e badge era idêntica; generalizar evita duas cópias a
  divergir (o bug clássico de indicadores de socket).

**Gates (frontend)**: `tsc` limpo · vitest **297/297** (+2) · build OK · lint limpo.
Backend não tocado.

**Commit**: `feat(frontend): indicador de realtime no canal de planta (#14)`.

**Escolha de task**: B (integração Redis do gateway) foi **saltada** — sem docker/
redis-server nesta máquina, não é verificável ("não inventar"). Fica para quando
houver Redis acessível.

**Pendente**: T10 (push de `main`, autorização).

---

## 2026-10-20 — CI: job browser-e2e (realtime da planta)

**Objectivo**: tornar a suite browser repetível em CI e bloquear regressões de
realtime antes do deploy.

**Feito**
- Novo job **`browser-e2e`** em `.github/workflows/ci.yml`: serviços Postgres+Redis,
  `npm ci` (backend+frontend), `playwright install --with-deps chromium`, build de
  ambos, `migration:run` (o schema não é auto-criado fora de produção), arranque de
  backend (`:3000`) e frontend (`:3001`), `wait-on` em `/api/health` e
  `/auth/login`, e `playwright test planta-realtime.spec.ts security-headers.spec.ts`.
  O admin é semeado por `BOOTSTRAP_ADMIN_EMAIL/PASSWORD` (o
  `BootstrapAdminService` cria-o no arranque).
- `deploy` passou a `needs: [backend, frontend, browser-e2e]`.

**Decisões**
- **`E2E_CHANNEL=chromium`** (browser do Playwright, não `chrome`/`msedge` do
  sistema): o runner do GitHub não tem esses; o Playwright instala o seu.
- **`session.spec.ts` fica fora do job**: exige `E2E_CLIENT_*` (uma conta de
  cliente), que o bootstrap não cria. O job cobre planta-realtime + security-headers.
- **Migrações explícitas antes do boot**: `migrationsRun` só corre em
  `NODE_ENV=production`; em `test` o schema tem de ser criado à parte.

**Verificação local**: a config exacta do CI (`E2E_CHANNEL=chromium`, os dois
specs) corre localmente com **2 passed** (planta-realtime ~46 s + security-headers),
com backend `:3000` e dev `:3001`. `e2e-planta-*` confirmado ausente no fim.

**Commits**: `ci: job browser-e2e (realtime da planta) com Chromium e serviços`.

**Pendente**: T10 (push de `main`, autorização).

---

## 2026-10-20 — Suite Playwright do realtime da planta (T7 repetível)

**Objectivo**: transformar o E2E ad-hoc de T7 numa spec reutilizável e correr a
suite localmente com prova verde.

**Feito**
- `frontend/e2e/planta-realtime.spec.ts` (novo): dois contextos de browser num
  evento `e2e-*` descartável (criado por API, apagado no `finally`). Prova:
  A adiciona uma mesa → B vê-a aparecer **sem reload** (via socket); com edição
  local em B, A grava outra → B mostra o aviso "mudou noutro dispositivo" e a mesa
  local **não** se perde. Segue a convenção da suite (credenciais do env, sem
  segredos em código, `E2E_BASE_URL` obrigatório).
- Corrida local: **1 passed (46.5s)** com backend `:3000` e dev `:3001`
  (`E2E_CHANNEL=chrome`). Evento `e2e-planta-*` confirmado ausente no fim (0).

**Decisões**
- **Não ligar ao CI neste batch**: exige orquestrar backend+frontend+Postgres+
  Redis+Chromium num job e uma política de flakiness — decisão de processo, não de
  código. Fica registada como pendente no `PLAN.md` (#5) e no `TODO.md`.
- Sem credenciais em código: reutiliza `E2E_ADMIN_EMAIL`/`E2E_ADMIN_PASSWORD` como
  `session.spec.ts`; a criação do evento usa a API com Bearer (não a UI).

**Commits**: `test(frontend): suite Playwright do realtime da planta (dois contextos)`.

**Gates**: `tsc` 0 erros (spec incluída no `tsconfig`); Playwright 1/1 verde local.

**Pendente**: ligar a suite browser ao CI (decisão), T10 (push, autorização).

---

## 2026-10-20 — T6 (login dev), T7 (E2E UI dois contextos) e T8 (spec do hook)

**Objectivo**: fechar os gaps da revisão v3 — provar que o login em dev funciona,
provar a adopção/aviso no DOM e cobrir o hook de socket.

**Feito**
- **T6 — não é bug**. Script Playwright: login real → `POST /api/auth/login 200`,
  cookies `sf_token`/`sf_refresh` presentes no contexto (httpOnly, SameSite=Lax,
  secure=false) e `localStorage.user` gravado. Com `waitForURL` (em vez de
  `waitForTimeout` fixo) a navegação para `/admin` acontece e **persiste após
  reload**. Veredicto: (a) era **timing do teste**, não falha de auth. Nota: o
  `set-cookie` não aparece em `res.headers()` do Playwright (o CDP omite-o), mas
  os cookies provam que o rewrite Next **propaga** o `Set-Cookie`.
  **Armadilha encontrada**: um dev server com hot-reload estragado
  (`__webpack_modules__[moduleId] is not a function`) serve o HTML mas não hidrata
  o React — clicar em "Entrar" faz submissão nativa do form para `/auth/login?` e
  nunca chama a API. **Limpar `.next` e reiniciar** resolve. Não é bug do produto.
- **T7 — E2E UI de dois contextos (verde)**. Dois browsers independentes, login real,
  `/admin` → tab Planta → mesmo evento `e2e-<ts>` (criado e apagado no fim, **nunca**
  `festa-teste-2026`). Resultado: `A_criou_mesa=true`; `B_adotou=true` em **2878 ms**
  (mesa nova apareceu no DOM de B **sem reload**, via socket); com edição local em B,
  A grava → `B_avisou=true` (banner "mudou noutro dispositivo") e
  `B_manteve_edicao=true` (a mesa local de B não se perdeu). Limpeza: DELETE 200 →
  GET 404; eventos `e2e-planta-*` das tentativas falhadas também removidos.
  `festa-teste-2026` confirmado intacto (`Principal v30`, sem novas alterações).
- **T8 — `use-planta-socket.test.tsx`** (novo, 8 testes, jsdom): liga com token
  actual e entra no `connect`; re-entra no `reconnect`; reemite `plantaUpdated`
  válido; ignora payload malformado (sem `plantaId`) e `null`; usa sempre o callback
  mais recente sem recriar socket; desliga no unmount; não abre socket sem `eventId`
  nem sem `NEXT_PUBLIC_WS_URL`.

**Decisões**
- O E2E dirige a UI real (adicionar mesa pela toolbar) e observa a adopção pelo DOM
  (`.planta-mesa`), em vez de arrastar no canvas — mais estável e prova o wiring
  socket→hook→`tratarPlantaRemota`→`adoptarPlantaRemota`.
- E2E sempre com evento próprio descartável; limpeza verificada (GET 404 no fim).

**Commits**: `41077d8 test(frontend): spec do usePlantaSocket`.
(T6/T7 são verificações; sem commit de produção.)

**Gates**: frontend — `tsc` 0 erros · vitest **295/295** (+8) · `build` OK · lint limpo.

**Pendente**: T10 (push de `main`, requer autorização), #5 (cdt), #13 (bump mcp).

---

## 2026-10-20 — Revisão v3 do batch T1–T4b/T3: correcção de doc e dívidas

**Objectivo**: fechar os pontos levantados na revisão do batch antes de qualquer push.

**Feito**
- **T9** (`PLAN.md`, nota serverless): a nota afirmava que o `serverless.main.ts`
  "não regista o `OrderGateway`" — **falso**. O ficheiro reutiliza `criarAplicacao`
  (linha 3) e o `AppModule` importa `WebSocketModule` (`app.module.ts:59`), logo o
  gateway **é instanciado**. A causa real é o runtime serverless não suportar WS
  persistentes nem fan-out entre invocações. Nota corrigida com a causa correcta.
- Dívidas 13/14/15 registadas na tabela `PLAN.md`: tipo duplicado backend/frontend,
  `use-planta-socket` sem indicador de estado, e `version` 1→30 da planta real de
  `festa-teste-2026` por E2E socket.

**Decisões**
- A correção de doc prova-se lendo os ficheiros (não só `ls`): `serverless.main.ts:3`
  chama `criarAplicacao`; `app.module.ts:59` importa `WebSocketModule`. É a lição da
  revisão — não escrever causa sem ler a linha.

**Commits**: (este) `docs(plan): corrigir causa do WS em serverless e registar dívidas`.

**Gates**: nenhum código tocado (só docs).

**Pendente**: T6 (diagnóstico do login em dev — pode ser P0), T7 (E2E UI de dois
contextos), T8 (spec do `use-planta-socket`), T10 (push, requer autorização).

---

## 2026-10-20 — Frontend #12: planta em realtime (T3)

**Objectivo**: consumir no `/admin` o `plantaUpdated` emitido pelo backend, sem
perder edições locais nem somar polling.

**Feito**
- `frontend/src/lib/use-planta-socket.ts` (novo): liga a `NEXT_PUBLIC_WS_URL`,
  emite `joinEventPlanta` no `connect`/`reconnect` e reemite `plantaUpdated`; a
  auth segue o padrão do `use-order-socket` (token do `getAccessToken`).
- `frontend/src/lib/planta.ts`: `decidirAdocaoRemota` (helper puro) + tipos
  `TipoAlteracaoPlanta`/`EventoPlantaRemota`/`DecisaoAdocaoRemota`.
- `admin/page.tsx`: `tratarPlantaRemota` chama o helper e aplica a decisão —
  `adoptar` → GET + aplica com guards de eco/edição local; `avisar` → banner com
  "Recarregar" (guarda a edição local como pendente antes de adoptar) e "Ignorar";
  `refetch-lista` → limpa `plantaId` e re-pede a lista (renomeada/apagada).

**Decisões**
- **`tipo` ausente = refetch da lista**: uma mensagem antiga sem `tipo` cai no ramo
  estrutural por segurança (não se assume que é um update inofensivo).
- **Aviso, não adopção, quando há trabalho local**: a rota `avisar` preserva sempre
  as edições por sincronizar; o "Recarregar" do aviso grava-as como pendente
  (recuperáveis pelo aviso de pendentes) antes de adoptar o servidor.
- **Sem polling**: o socket complementa o 409 existente; nada de `setInterval` novo.

**Commits**: `9e10b37 feat(frontend): receber plantaUpdated em realtime (adopta ou avisa)`.

**Gates**: frontend — `tsc` 0 erros · vitest **287/287** (+9) · `build` OK · lint
limpo. E2E real (socket.io, backend `:3000`, dois clientes management):
login → ambos `joinEventPlanta` → PATCH renomear → ambos recebem
`{plantaId, version, tipo:'renomeada'}`. Estado de `festa-teste-2026` reposto
(planta renomeada de novo para "Principal").

**Pendente**: T5 (push de `main`, requer autorização explícita; `main` com 11
commits locais à frente de `origin/main`).

---

## 2026-10-20 — Contrato `tipo`, room de planta restrita e auditoria de docs (T1–T4b)

**Objectivo**: fechar a análise aberta sobre o #12-backend — desambiguar o rename
(que não incrementa `version`), restringir o canal de planta a `MANAGEMENT_ROLES`,
provar a DI nova, e arrumar dívida de docs/segurança antes do push.

**Feito**
- **T1** — `emitPlantaUpdate(eventId, plantaId, version, tipo)`; `tipo` é
  `'criada'|'guardada'|'renomeada'|'apagada'` (union exportada `TipoAlteracaoPlanta`).
  As 5 emissões no `floor-plan.service.ts` passam o tipo (criar/guardar/renomear/
  apagar/guardarPrincipal).
- **T1** — a emissão passa a usar a room `event:<id>:planta`, reservada a
  `MANAGEMENT_ROLES`. Novo handler `joinEventPlanta` reutiliza
  `MembershipService.roleEfetiva` (herda o bypass de superadmin) e verifica a
  membership **antes** do rate-limit, para não gastar tentativas nem distinguir
  existência por erro. A room geral do evento (`event:<id>`, dos pedidos) deixa de
  receber metadados de planta.
- **T2** — `backend/src/websocket/order.gateway.spec.ts` (20 testes): emissão local
  vs. publish com `subscriberAtivo`, teste negativo de room (nunca `event:<id>`),
  wiring `ready`/`end` do subscriber (via mock do `ioredis`), join restrito
  (superadmin/organizer entram; kitchen/estranhos não) e a ordem
  membership-antes-do-rate-limit.
- **T4b** — auditoria de segredos: só `.env.example` estão tracked; os `.env` reais
  (raiz, backend, frontend) estão gitignored e nunca aparecem na história;
  `admin123` vive só no `.env` local (gitignored). `.github/workflows/ci.yml` cobre
  lint, testes, build, e2e (Postgres+Redis) e migrações no deploy.
- **T4** — removido heading duplicado no `PROGRESS.md` (bloco órfão 234-237);
  criado `TODO.md` (índice estado/prioridade/dependências); registada no `PLAN.md`
  a limitação "WebSocket indisponível em serverless".

**Decisões**
- **Room dedicada em vez de reutilizar `event:<id>`**: separa autorização de
  transporte. O `joinEvent` continua aberto a qualquer membro (pedidos/KDS precisam),
  e só management entra no canal de planta. Não foi preciso tocar no realtime de
  pedidos.
- **`tipo` no payload**: resolver sem `version` não permite distinguir um rename
  (não incrementa `version`) de um ping de no-op. O `tipo` desambigua
  rename/delete/update sem mexer na semântica 409 do PUT.
- **Membership antes do rate-limit**: a ordem contrária gastava tentativas de
  não-membros e devolvia "Demasiados pedidos" em vez de "Não pertence", revelando
  existência do evento.
- **WebSocket serverless**: documentado em vez de "corrigido". O entrypoint
  serverless não regista o gateway; quem quer realtime usa o `main.ts`.

**Commits**: `13d0ca4 feat(backend): tipo e room restrita no plantaUpdated` ·
`6896af2 test(backend): spec do OrderGateway (fallback Redis e join de planta)` ·
commit de docs (heading duplicado + `TODO.md` + nota serverless).

**Gates**: backend — `tsc` 0 erros · vitest **482/482** (+20) · `build` OK · lint 4
warnings pré-existentes · boot `:3011` com `Nest application successfully started`
(DI de `MembershipService` resolvida, sem `can't resolve`).

**Pendente**: T3 (frontend #12 realtime — `joinEventPlanta`, `decidirAdocaoRemota`,
eco, `tipo !== 'guardada'` → `getPlantas`).

---

## 2026-10-20 — Planta em realtime (roadmap #12, backend)

**Objectivo**: emitir um aviso quando uma planta muda, para outros dispositivos
do mesmo evento o saberem sem dependerem do 409 no próximo PUT. Âmbito desta
batch: **só backend** (o frontend fica para batch própria).

**Feito**

- `websocket/order.gateway.ts`: canal `planta:updates` + `emitPlantaUpdate(eventId,
  plantaId, version)`; o subscriber Redis passou a subscrever `order:updates` e
  `planta:updates` e a distinguir por canal, re-emitindo `plantaUpdated`
  (`{plantaId, version}`) para a room `event:<id>`. O evento **não** leva o
  documento.
- `modules/event/floor-plan.service.ts`: injecção do `OrderGateway` e emissão
  depois de cada mutação bem-sucedida — `criar`, `guardar`, `renomear`, `apagar`,
  `guardarPrincipal`. Nos `throw` (409/404/400) não emite.
- **Robustez (bug pré-existente)**: `emitOrderUpdate`/`emitPlantaUpdate` só
  publicam no Redis quando o subscriber está efectivamente `ready`
  (`subscriberAtivo`); com Redis em baixo caem na emissão local directa. Antes,
  com `REDIS_URL` definido mas Redis inacessível, o `publish` falhava e o evento
  era perdido — reproduzido no E2E com Redis parado.
- `floor-plan.service.spec.ts`: mock do gateway, actualizadas as 4 construções e
  testes de emissão/não-emissão em criar e guardar + asserts em renomear/apagar/
  guardarPrincipal.

**Verificação**

- Gates backend: `tsc` limpo · vitest **462/462** (antes 458; +4) · `build` OK ·
  `lint` (4 warnings pré-existentes, nenhum novo).
- E2E real (socket.io + HTTP, evento temporário apagado no fim): login → cliente
  socket faz `joinEvent` na room → `PATCH` renomear planta → chega
  `plantaUpdated {plantaId, version}` correctos. Corrido com Redis parado, o que
  prova o caminho de fallback local (sem a correcção, não chegava nada).

**Decisões**

- Reutilizar o `OrderGateway` (mesma auth/rooms/membership/rate-limit) em vez de
  criar um segundo gateway: `WebSocketModule` é `@Global` e já exporta o gateway.
- O evento transporta só `{plantaId, version}`; o cliente decide se refaz o GET
  (evita acoplar o WS ao formato do documento e a payloads grandes).

**Pendente**

- Frontend: subscrever `plantaUpdated`, adoptar a versão remota quando não há
  edições locais por sincronizar; senão manter o painel de conflito actual.

---

## 2026-10-20 — Multi-planta (roadmap #11)

**Objectivo**: várias plantas por evento (salão + esplanada), deixando de haver
uma única `events.floorPlan`.

**Backend**

- Tabela `floor_plans` (`1790600000000-CreateFloorPlans`): `eventId` (FK
  `ON DELETE CASCADE`), `nome` único por evento, `documento` JSONB, `version`,
  timestamps. Backfill `"Principal"` a partir de `events.floorPlan`/`floorPlanVersion`
  e limpeza das colunas antigas; `down()` reconstrói as colunas e repõe a
  `"Principal"`. A migração **foi corrida** contra a BD Neon.
- `FloorPlanEntity`; `EventEntity` perde `floorPlan`/`floorPlanVersion`.
- `FloorPlanService` (novo) com `listar/criar/obter/guardar/renomear/apagar` e os
  compat `obterPrincipal/guardarPrincipal`. Helpers de documento movidos do
  `EventService` (`lerFloorPlan`, `normalizarZonaPlanta`, `normalizarDimensoes`,
  `clampNumero`, `ehViolacaoUnica`).
- `FloorPlanController` (novo): 8 rotas sob `/events/:id/plantas` (a última não
  pode ser apagada → 400; nome duplicado → 409; `PUT` com `version` divergente →
  409) e o compat `/events/:id/planta` sobre a linha `"Principal"`.
- Auditoria: regra de segmento `plantas` → acção `PLANTA` no interceptor (o
  sufixo `/planta` do compat cai na mesma regra).

**Frontend**

- `lib/api.ts`: `getPlantas`, `criarPlanta`, `getPlanta(eventId, plantaId)`,
  `guardarPlanta(eventId, plantaId, dados)`, `renomearPlanta`, `apagarPlanta`
  (`PlantaResumo`); removidos os wrappers compat-only.
- `lib/planta.ts`: `chaveCachePlanta`/`chavePlantaPendente` passam a aceitar id
  (`sf:planta:<sc>[:<id>]`), `chavePlantaAtiva(sc)` guarda a última planta
  conhecida por evento, `chaveContextoPlanta(sc, id)` dá a identidade das refs em
  memória (legado sem id = `legado:<sc>`), e `migrarChavesLegadasPlanta` copia
  legacy→id (só se a nova não existir) e remove sempre a legacy.
- `admin/page.tsx`: efeito de lista (auto-cria `"Principal"` só se vazio e o
  separador estiver aberto ou houver pendente legado; 404 do GET por id volta a
  pedir a lista), efeito de carga por planta com save adiado/pendente por
  contexto, `podeEditarPlanta` bloqueia edições enquanto a lista não resolve, e o
  arranque usa já a última planta guardada (paraleliza lista + carga) com guarda
  para não adoptar documento de outro evento. UI: selector de planta, botões
  Nova/Renomear/Apagar (desactivado com uma só planta) e diálogo único.

**Decisões**

- Versão-base e pendente são **por planta** (`legado:<sc>` enquanto o id não é
  conhecido), não por evento como antes — era a única forma de duas plantas do
  mesmo evento não partilharem versão.
- `migrarChavesLegadasPlanta` corre **sempre** que a lista resolve, não só com
  lista nova: um pendente legado do evento actual ficaria invisível para sempre.
- Auto-criar `"Principal"` fica atrás de (`activeTab === 'planta'` ou pendente
  legado) para não escrever no backend só por abrir o admin sem visitar o
  separador.

**Feito e verificado**

- Gates backend: `tsc` limpo, `vitest` **458/458**, `build`, `lint` (4 warnings
  pré-existentes).
- Gates frontend: `tsc` limpo, `vitest` **278/278**, `build`, `lint` sem avisos.
- Playwright (Chrome headless, evento temporário apagado no fim): auto-criação da
  `"Principal"`; editar a Principal e criar `"Esplanada"` sem perder a primeira;
  mesa por planta; renomear; reload mantém a planta activa e o cache por id;
  apagar a segunda volta à Principal e limpa o cache; botão Apagar desactivado com
  uma só planta. Sem tocar em `festa-teste-2026`.

**Pendente**

- Nada funcional. Revisão de batch na entrada seguinte.

---

## 2026-10-20 — Revisão de batch do #11 (multi-planta)

Revisão lançada a dois subagentes (`backend-specialist` + `frontend-specialist`).

### O que está bem

- **Migração aditiva e reversível**: `1790600000000-CreateFloorPlans` cria
  `floor_plans`, faz backfill da `"Principal"` a partir de
  `events.floorPlan`/`floorPlanVersion` e só então remove as colunas antigas;
  `down()` reconstrói as colunas e repõe a `"Principal"`. Registada em
  `migrations/index.ts`. Corrida contra a BD Neon (facto: output do script).
- **Isolamento por planta do optimistic locking**: `version` vive na linha da
  tabela, não no evento — duas plantas do mesmo evento não partilham versão
  (`floor-plan.service.ts`, `guardar`).
- **Contrato HTTP consistente** (`floor-plan.controller.ts`): 409 em `PUT` com
  `version` divergente e em nome duplicado; 400 ao apagar a última planta;
  compat `/events/:id/planta` sobre a linha `"Principal"`.
- **Frontend — guard pós-await**: `enviarPlantaContexto`/efeito de carga fecham
  com guarda por `chaveContextoPlanta`/`plantaArranque`; nenhum caminho async
  escreve estado de outro evento (linhas ~1310, ~1371 em `admin/page.tsx`).
- **Helpers puros testados**: `lib/planta.ts` (chaves por planta, migração de
  legacy) com `planta.test.ts` — 128/128.

### O que está mal / a verificar

- [corrigido] ⚠️ **Catch 404 apagava a preferência de outro evento**: sem o guard
  `lerPlantaAtiva() !== plantaArranque` antes de limpar `sf:planta-ativa`, um GET
  404 de um id herdado de outro evento apagava a planta activa do evento
  destino. Reposto o guard (linha ~1371); provado por E2E — com o guard removido
  o caso 6 falha.
- [corrigido] ⚠️ **Diálogo sem estado de processamento**: `confirmarPlantaDialogo`
  não bloqueava duplo clique nem `Enter` repetido. Acrescentado
  `plantaDialogoAProcessar` (guarda no início, `loading`/`disabled` nos botões,
  `finally`).
- [corrigido] ⚠️ **Closure de `plantas` na remoção**: o ramo `apagar` computava
  `restantes` a partir da closure e fazia `setPlantas(restantes)` — passível de
  reverter uma lista actualizada entretanto. Trocado por actualização funcional
  `setPlantas((prev) => prev.filter(...))`.
- [corrigido] ⚠️ **Erro do diálogo sem `role="alert"`**: leitor de ecrã não
  anunciava. Acrescentado.
- [a verificar] A análise do subagente backend chegou truncada; os pontos de
  `down()`/FK `ON DELETE CASCADE`/unique `(event, nome)` foram lidos no código,
  não confirmados por execução da migração inversa.

### O que acrescentar

- Teste de integração do efeito que chama `decidirPlantaRemota`/`migrarChaves…`
  (a cobertura actual é de helpers puros + E2E).
- Alternativa ao `role="alert"` dentro do `<Dialog>` se o `Dialog` passar a gerir
  `aria-describedby`.
- [a verificar] Confirmar comportamento do compat `/planta` quando não existe
  linha `"Principal"` mas existem outras (hoje: PUT cria; GET devolve vazio).

### Veredicto

Sólido; correcções aplicadas e gates verdes. Pode avançar. Dívida nova: nenhuma
crítica — as duas notas "a acrescentar" são melhorias, registadas aqui.

---

## 2026-10-20 — Select "Agrupar por" recalcula os grupos (revisão do #8)

**Objectivo**: fechar as pontas da revisão do #8 — a armadilha do selector e o
estado divergente entre o selector da planta e o lote manual.

**Feito**
- `loteOrigem: 'planta' | 'manual' | null`; `prepararLotePlanta(modo)` extraído de
  `gerarQrsDaPlanta`; `gerarQrsDaPlanta(modo = loteAgrupar)`.
- Selector "Agrupar por": ao **entrar** em "Zona" com lote da planta já gerado →
  recalcula (`gerarQrsDaPlanta('zona')`); ao **sair** → limpa grupos. Antes: só
  limpava ao sair, ficando "Zona" com folhas em chunks.
- `gerarLote` (diálogo de QRs): marca origem `manual`, limpa grupos e repõe o
  selector em "Ordem da planta" — senão ficava "Zona" sem grupos nenhuns.
- `descartarLote` limpa também a origem; falha do `gerarLote` limpa grupos/origem.
- Botão "Gerar QRs das mesas" passa a `onClick={() => gerarQrsDaPlanta()}` — sem
  isso o evento do click era o argumento `modo`.
- Lugares já ajustados no painel sobrevivem ao recálculo (merge
  `prev[mesa] ?? lugares[mesa] ?? loteLugaresPadrao`).

**Verificação** (Playwright, Chrome real, `:3001` com build novo;
`festa-teste-2026`)
- Gerar com "Ordem da planta" → 1 folha sem títulos; mudar **só o selector** para
  "Zona" → 2 folhas: "Zona 1" (Mesa A) e "Sem zona" (Mesa B, C). Volta a "Ordem
  da planta" → 1 folha; reentrada em "Zona" → 2 folhas.
- PDF com `data-print='lote'` → 2 páginas; ordem no DOM (define as quebras):
  Zona 1 → Sem zona. **Texto do PDF não extraído** (fontes subsetadas do Chrome).
- Lote manual no diálogo de QRs com o selector em "Zona" → selector passa a
  "Ordem da planta", 1 folha sem títulos.
- `:3001` morto e scripts temporários removidos no fim.

**Decisão (do utilizador)**: manter "Imprimir → Guardar como PDF" (zero
dependências); `jspdf` descartado por agora. Push de `main` autorizado.

**Commits**: `3eb9ede fix(frontend): recalcular grupos do lote ao mudar Agrupar por`.

**Gates**: `tsc` 0 erros · vitest 273/273 · lint limpo · `build` OK.

**Pendente**: nenhum para o #8. Seguinte: #11 multi-planta.

---

## 2026-10-20 — Export PDF por zona (roadmap #8)

**Objectivo**: o gerador de QRs em lote ordenava por zona mas as folhas eram
chunks de `colunas × linhas`, podendo misturar zonas e partir zonas no meio de uma
folha. Uma zona por folha.

**Feito**
- `lib/qr-lote.ts`: `agruparFolhasPorZona(grupos, porFolha)` (uma folha por zona,
  `titulo` repetido quando a zona não cabe, zonas vazias não geram folha) — 5 testes.
- `components/admin/qr-folhas.tsx`: componente `QrFolhas` com a folha + QRs +
  título (antes havia o mesmo JSX duplicado no preview e na área de impressão).
- `admin/page.tsx`: estado `loteGrupos` (grupos fixados **no momento da geração**,
  a partir de `agruparMesasPorZona`); memo `folhasLote` (por zona se houver
  grupos, senão o chunking de sempre); o selector "Agrupar por" limpa os grupos
  quando se volta a "Ordem da planta"; `descartarLote`/`gerarLote` limparam
  também.
- `globals.css`: `.qr-sheet-titulo` (ocupa a linha toda do grid; claro em ecrã,
  preto no print).

**Decisões**
- Sem dependências novas: "Imprimir" continua a ser o botão e o browser dá
  "Guardar como PDF" (já há `@page A4`, `body[data-print='lote']` e
  `break-after: page` — só faltava o título e o agrupamento por zona).
- Os grupos entram no estado do lote, não são recalculados na impressão: se a
  planta mudar depois de gerar os QRs, o lote impresso não muda (como já
  acontecia com `loteGerado`).

**Verificação** (Playwright, Chrome real, `:3001` com build novo; evento
`festa-teste-2026`): "Agrupar por → Zona" + "Gerar QRs das mesas" → 2 folhas —
"Zona 1" com a Mesa A; "Sem zona" com as Mesas B e C; `page.pdf()` com
`data-print='lote'` → **2 páginas**; voltando a "Ordem da planta" → 1 folha sem
títulos. Instância morta e script temporário removido no fim.

**Commits**: `7ec86f8 feat(qr): uma folha por zona no lote de QRs (roadmap #8)`.

**Gates**: `tsc` 0 erros · vitest **273/273** (eram 268, +5) · lint limpo ·
`build` OK.

**Pendente**: nenhum para o roadmap #8. (Dívida nova: nenhuma.)

---

## 2026-10-19 — Auditoria com `before` em todas as rotas de escrita (dívida #1)

**Objectivo**: fechar a dívida #1 — o interceptor global de auditoria já capturava
o `after` (resultado) mas só o PUT da planta capturava o `before` (estado anterior).
Estender o mecanismo às restantes rotas de escrita, sem duplicar registos (o serviço
não volta a chamar o `AuditService`).

**Feito**
- **Interceptor** (`audit.interceptor.ts`): novos símbolos `AUDIT_DETAILS_EXTRAS`,
  `AUDIT_EVENT_ID` e `AUDIT_ENTITY_ID`; `definirAuditBefore(req, antes, extras?)` passa
  a fundir `extras` em `details`; novos `definirAuditEvento(req, eventId)` e
  `definirAuditEntidade(req, entityId)`; interface `SnapshotAuditoria`
  (`{ antes?, eventId?, entidadeId?, extras? }`); helper `arquivarAuditoria(req)` que
  fecha os três setters (os controllers limitam-se a passá-lo). `eventoEfetivo`/
  `entidadeEfetiva` = `override ?? base` garantem que um override ausente (`undefined`)
  não apaga o valor derivado do path/body.
- **Evento `eventId`**: o interceptor deriva-o de `req.params.eventId`/`req.body.eventId`.
  Rotas como `PATCH /products/:id/stock`, `PATCH kitchen/orders/:id/status`,
  `POST /cash-closure/:id/fechar` e `PATCH /events/:id*` não o trazem → o serviço
  passa `eventId` explicitamente (produto→evento, pedido→evento, caixa→evento) para o
  log não sair do escopo do tesoureiro.
- **Rotas passam a arquivar `before`** (o serviço constrói o snapshot; o controller
  passa `arquivarAuditoria(req)`):
  - `catalog`: `PATCH /:id`, `DELETE /:id` (o stock já tinha sido migrado antes).
  - `cash-closure`: `POST /:id/fechar` (migrado antes) e `POST /abrir` (unificado:
    era o último ponto a gravar `CREATE` pelo `AuditService` **e** `OPEN` pelo
    interceptor; fica só o `OPEN`, com `entityId` = id da caixa via `entidadeId`).
  - `balance`: `load`, `deduct`, `reverse/:movementId`, `transfer` (regista os **dois
    lados** + `extras {fromEventId,toEventId}`), `extend`, `unarchive`, `notified`.
  - `order`: `PATCH /:id/status`, `POST /:id/cancel`.
  - `kitchen`: `PATCH kitchen/orders/:id/status`.
  - `public-screen`: `PATCH public/pedidos/:id/entregue`.
  - `event`: `PATCH /:id`, `PATCH /:id/status`, `PATCH /:id/settings`,
    `POST /:id/members`, `DELETE /:id/members/:userId`, `DELETE /:id`.
  - `user`: `PATCH /:id`, `DELETE /:id` (snapshot via `toPublicUser` — **sem password**).
- Sem `before` (não há estado anterior): `POST` de criação e `POST /import`.
- **Snapshots sem relações pesadas**: em `catalog.update`/`softRemove` e
  `event.update` o snapshot exclui a relação `event`/o campo `floorPlan` — um evento
  com muitas mesas ultrapassava o corte de 8000 chars do interceptor e o `before`
  era substituído por `{resumo:'resposta extensa'}`, perdendo-se por inteiro.
- Testes: 7 novos em `balance.service.spec.ts` (load/deduct/reverse/transfer/extend/
  unarchive/notified) + 2 em `order` + 1 em `kitchen` + 1 em `public-screen` + 6 em
  `event` + 2 em `catalog` + 2 em `user` + 2 em `audit.interceptor.spec.ts` (override
  de `entityId` e snapshot de criação sem `antes`).

**Decisões**
- O **serviço** constrói o snapshot completo (tem todos os dados: antes + evento +
  extras); o **controller** só o arquiva no `req` — evita que os serviços de domínio
  dependam do `AuditService` (registo duplicado).
- `arquivarAuditoria(req)` é o único ponto que toca nos símbolos do `req`; os
  controllers não conhecem `definirAuditBefore`/`definirAuditEvento`/`definirAuditEntidade`
  directamente.
- Um mecanismo só para a auditoria: os registos directos do `AuditService` no
  `catalog` (ajuste de stock) e no `cash-closure` (fechar e abrir) foram removidos —
  deixavam **duas** entradas por operação. `catalog.module`/`cash-closure.module`
  perderam o `AuditModule` e os serviços o `AuditService`.

**Verificação em execução** (instância de teste em `:3100`, `NODE_ENV=test`, build
fresco; parada no fim): `PATCH /products/:id` → `before` de 306 chars com o produto
sem `event` aninhado; `PATCH /events/:id` → `before` de 415 chars com
`floorPlanVersion` mas **sem** a chave `floorPlan`; `entityId`/`eventId` correctos em
ambos. O arranque da app valida também a injecção de dependências após remover o
`AuditModule` dos dois módulos.

**Gates**: `tsc` 0 erros · vitest **438/438** · `lint` com os 4 avisos pré-existentes
(nenhum novo) · `build` OK (`nest build`).

**Pendente**: nenhum para a dívida #1. (Dívida nova: nenhuma.)

---

## 2026-10-19 — Versão-base da planta passa a ser por evento (dívida #12)

**Objectivo**: dívida #12, descoberta ao validar a #5 — `plantaVersionRef` era um
ref único, escrito só quando um GET resolvia. Ao trocar de evento e editar antes de
a resposta do novo evento chegar, o PUT levava a versão do evento anterior → **409**
e painel de conflito espúrio (sem perda de dados: a edição ficava em `pendente`).

**Feito**
- `plantaVersionRef` substituída por `plantaVersoesRef` (`Record<shortCode, number>`)
  e `plantaGravarAdiadoRef` (`Record<shortCode, true>`).
- `enviarPlantaContexto` deixa de receber `version`: lê-a do mapa por `shortCode`.
  Sem versão conhecida, a gravação é **adiada** (marca em `plantaGravarAdiadoRef`,
  mostra «A guardar…» se o evento estiver activo, retorna) em vez de enviar a versão
  errada. No sucesso, grava `r.version ?? version + 1` no mapa do evento.
- Efeito de carga: `plantaVersoesRef.current[plantaShortCode] = versaoServidor` e, se
  havia gravação adiada, limpa a marca e chama `agendarGuardarPlanta(...)` (debounce
  de 800 ms) com o estado actual.
- Flush de pendente cross-evento semeia o mapa com a versão guardada, condicional
  (`version?: number` no tipo de `plantaPendenteRef` — versão desconhecida é válida).
- Se o GET falhar (offline), a gravação adiada é registada como `pendente` para o
  aviso de outros eventos.
- `registarPendentePlanta(shortCode, mesas, zonas, version?)` centraliza a escrita da
  chave `sf:planta-pendente:*` (usada na falha de gravação e no caminho offline).
- Handlers de conflito escrevem o mapa (`recarregarPlantaRemota`/`forcarGuardarPlanta`
  = `conflito.version`; `descartarPlantaLocal` = 0).

**Verificação (browser, Playwright)**: cache local semeada com uma mesa e o GET do
evento retido à mão; arrasto antes da resposta (nenhum PUT, sem conflito); resposta do
servidor (v27) libertada → PUT imediato **com `version: 27` → 200**, indicador
«Guardado», sem painel de conflito. Antes da correcção este PUT levava a versão do
outro evento → 409.

**Incidente e recuperação**: a cache semeada tinha só 1 mesa e o PUT substituiu o
documento todo → as Mesas B e C do evento de teste desapareceram (Mesa A voltou com
id sintético). Restaurado **exactamente** a partir do `before` da auditoria
(`/api/audit/:id`, entrada PLANTA das 18:22:10): 3 mesas com ids originais, zonas e
dimensões intactas (v30). Confirma o valor prático do `before` (dívida #1).

**Gates**: `tsc` 0 erros · vitest **268/268** · `lint` limpo · `build` OK
(`Compiled successfully`). **Pendente**: repor após cada verificação que mexe no
documento inteiro; a auditoria já provou servir de rede.

**Commits**: (fix) `frontend: versão-base da planta por evento (dívida #12)`.

---

## 2026-10-19 — Flag de edições da planta passa a ser limpa (dívida #5)

**Objectivo**: dívida #5 — `plantaEditadaDesdeCargaRef` só era reposta a `false` no
início de cada carga; depois de uma gravação com sucesso continuava `true`, e
`decidirPlantaRemota` ignorava (`'ignorar'`) qualquer resposta remota subsequente.

**Feito**
- Novo `plantaEdicaoSeqRef` (contador) e helper `marcarPlantaEditada()`, que agora é
  a única forma de marcar edição (substituiu 4 atribuições directas).
- `enviarPlantaContexto` captura `seqDoEnvio` antes do `await` e, no sucesso, limpa
  a flag **só se não houve edições entretanto** (`plantaEdicaoSeqRef.current ===
  seqDoEnvio`) — evita que uma gravação antiga seja tomada como representativa do
  estado actual e deixe uma resposta remota atrasada sobrescrever edições novas.
- `esquecerEdicoesLocais()` em `recarregarPlantaRemota` (adoptar a versão do
  servidor) e em `descartarPlantaLocal`: nesses casos também deixou de haver edições
  locais por gravar; a sequência avança para uma gravação em voo não contar como
  actual.

**Verificação em browser real** (Playwright, `festa-teste-2026`): GET `/planta`
retido à mão e libertado só depois de a gravação (PUT 200, `v25`) ter sucesso —
com o `id`/`volta` por outro evento para que o GET retido fosse o da reaproximação.
A resposta injectada (Mesa A do servidor em 12,88) **foi aplicada**: mesa passou a
`12%,88%`, cache local reescrita, zero erros. Como a flag só podia estar `false`
pelo caminho novo (a carga e o arrasto marcaram-na `true`), isto prova a limpeza.
Na mesma sessão, com a resposta a chegar *antes* da gravação, o comportamento
mantém-se: a edição local não é sobrescrita (o `'ignorar'` protegido continua
coberto pelos testes de `decidirPlantaRemota`). Conteúdo do evento reposto
(Mesa A em 35,35).

**Observação nova** (registada como dívida #12 no `PLAN.md`): ao trocar de evento e
editar antes de o GET do evento novo resolver, o PUT leva a versão do evento
anterior → **409** e conflito espúrio (apareceu ao montar esta verificação).

**Gates**: frontend `tsc` limpo, **268/268**, lint sem warnings, build ok.

---


**Objectivo**: dívida #6 — o fundo translúcido da zona era obtido concatenando alfa
ao texto da cor.

**Feito**
- Localizado o sítio real: `admin/page.tsx:4215` fazia `` `${zona.cor}22` `` (a nota
  da dívida apontava para `renderSvgPlanta`, que já usava `fill-opacity="0.16"` e
  nunca teve o problema).
- Novo helper puro `fundoZona(cor, percentagem = 16)` em `lib/planta.ts` que devolve
  `color-mix(in srgb, <cor> <pct>%, transparent)`; a percentagem é limitada a 0-100
  (NaN cai no valor por omissão). `PERCENTAGEM_FUNDO_ZONA = 16` coincide com o
  `fill-opacity` do SVG, para o canvas e o PNG exportado ficarem iguais.
- `color-mix` aceita qualquer formato de cor (`#rgb`, `#rrggbb`, `#rrggbbaa`,
  `rgb()`, `hsl()`, nomes), ao contrário da concatenação, que só funcionava com hex
  de 6 dígitos (com `#08f` produzia `#08f22`, inválido, e o browser descartava a
  declaração — fundo transparente).

**Testes**: `describe('fundoZona')` com 3 casos (valor por omissão; cinco formatos de
cor equivalem-se; limites 0/100/NaN). Frontend **268/268**.

**Verificação em browser real** (Playwright, `festa-teste-2026` v22 → v23 → v24):
cor da Zona 1 trocada por `#08f` via API, `getComputedStyle` do `.planta-zona`
devolveu `color(srgb 0 0.533333 1 / 0.16)` (α = 0,16 ✓) e borda
`rgb(0, 136, 255)`; cor reposta em `#3b82f6` no fim. Zero erros de página.

**Gates**: frontend `tsc` limpo, 268/268, lint sem warnings, build ok
(`Compiled successfully in 7.8s`).

---

## 2026-10-19 — Binário nativo do SWC truncado (dívida #8)

**Objectivo**: dívida #8 — o binário `@next/swc-win32-x64-msvc` estava truncado e o
frontend caía no compilador alternativo, com avisos em cada build.

**Feito**
- Provado o defeito antes de mexer: `node`
  `require('.../next-swc.win32-x64-msvc.node')` falhava com *«is not a valid Win32
  application»*; tamanho instalado **18 449 860 B** contra **148 387 320 B**
  esperados (soma dos 3 ficheiros em `dist.unpackedSize` no registro). O magic `MZ`
  era normal (PE do Windows) — o sinal real era o tamanho.
- Correcção: `rm -rf node_modules/@next/swc-win32-x64-msvc` +
  `npm install --prefer-online` na raiz (monorepo com workspaces; o pacote está
  hoisted). `package-lock.json` não mudou (a versão já era a 15.5.24).
- Verificação: binário com **148 386 816 B** e a carregar **OK**.

**Medições (build frio, `.next` apagado)**
- Antes: 80 s, `Compiled successfully in 20.9 s` com avisos repetidos
  «⚠ Attempted to load @next/swc-win32-x64-msvc, but an error occurred…».
- Depois: 72 s, `Compiled successfully in 16.4 s`, **zero** ocorrências de
  `swc|wasm` no log do build.
- A diferença de tempo é modesta porque o Next 15 faz fallback para o compilador
  alternativo sem falhar o build — o ganho é sobretudo deixar de ter um binário
  inválido e avisos ruidosos.

**Gates**: frontend `tsc` limpo, **265/265**, lint sem warnings, build ok.
(`node_modules` é ignorado pelo git — a correcção é do ambiente, não do
repositório.)

---

## 2026-10-19 — `/health/ready` devolve 503 com dependência unhealthy (dívida #9)

**Objectivo**: dívida #9 — `/api/health/ready` respondia **200** mesmo com
`status: "unhealthy"`, enganando readiness probes (o load balancer mantinha tráfego
a uma instância incapaz de servir).

**Feito**
- `ready()` passa a definir o código HTTP: **503** quando a base de dados falha ou
  o Redis está configurado e não está `ready`; 200 nos restantes casos. O corpo
  mantém `status`/`timestamp`/`dependencies`.
- `dependencies.redis` ganha o estado explícito **`disabled`** quando
  `REDIS_URL` não está definido — a app funciona em degradação segura sem Redis
  (`RedisService.isEnabled`), por isso a ausência não pode ser lida como falha.
  Antes reportava `unhealthy` e mantinha 200 (contraditório).
- `@Res({ passthrough: true })` para fixar o status sem interferir no corpo (evita
  entregar a decisão ao filtro global de excepções).
- 8 testes novos em `health.controller.spec.ts` (200 com Redis desativado/pronto,
  503 com Redis em `connecting`, 503 com BD em baixo mesmo com Redis pronto,
  `disabled` no corpo, timestamp ISO, `live` sem tocar em dependências, `check`).
  O teste e2e da rota passa a verificar o **contrato** (503 ⇔ alguma dependência
  `unhealthy`) em vez de esperar 200 cego, já que o ambiente e2e pode não ter Redis.

**Decisões**
- Redis **ausente** ≠ Redis **em baixo**: só o segundo derruba a readiness. Assim o
  deploy sem Redis (Vercel) não é retirado de rotação, mas uma falha real de Redis
  é visível para as probes.
- Correlação status↔corpo testada no e2e para o teste continuar válido com ou sem
  Redis a correr localmente.

**Commit**: `12e6d35 fix(health): /health/ready devolve 503 com dependencia unhealthy`

**Gates**: backend `tsc` limpo, **412/412** (404 + 8), build ok, lint 4 warnings
pré-existentes.

**Verificação (execução real)**: duas instâncias do build em portas 3010/3011
(NODE_ENV=test, sem seeders), usando a BD real:
- sem `REDIS_URL` → `{"status":"ready",...,"redis":"disabled"}` **HTTP 200**;
- `REDIS_URL=redis://127.0.0.1:6399` (inacessível) →
  `{"status":"unhealthy","database":"healthy","redis":"unhealthy"}` **HTTP 503**;
- `/api/health` continua **200** (não depende de dependências) e `/api/health/live`
  **200**.\
Nota: a instância de desenvolvimento em `:3000` (PID do utilizador) continua com o
código antigo até ser reiniciada.

---

## 2026-10-19 — Aviso de pendentes derivado do armazenamento + idade do conflito viva (dívidas #3 e #4)

**Objectivo**: dívida #3 — o `plantaAviso` (edição de um evento anterior ficou por
sincronizar) era limpo no arranque de cada carga e nunca sobrevivia a um reload;
dívida #4 — a idade do pendente no painel de conflito ficava congelada no render.

**Feito**
- **#3**: substituído o estado `plantaAviso` por `plantaPendentesOutros`, derivado
  do armazenamento com `pendentesDeOutrosEventos(chaves, shortCodeAtual)` (novo
  helper puro em `lib/planta.ts`). Como a chave `sf:planta-pendente:*` só existe
  depois de uma falha de gravação (é removida em cada sucesso), a lista é sempre
  verdadeira; recalcula-se na carga do evento, após limpeza de órfãos e após cada
  tentativa de gravação (sucesso ou falha). O banner lista os eventos pelo nome e
  cada um tem botão **«Ir para <evento>»** que muda o evento — a carga desse evento
  oferece ou reenvia o pendente. Removido o botão «Fechar» (o aviso resolve-se ao
  reconciliar, não se dispensa).
- **#4**: `agoraIdade` (estado) + intervalo de 30 s **activo só enquanto o painel
  de conflito estiver aberto**; `descreverIdade(ts, agora)` passa a receber o
  instante actual, pelo que a idade acompanha o tempo real.
- 3 testes novos para `pendentesDeOutrosEventos` (com/sem pendente de outro evento,
  ordenação, chaves sem shortCode).

**Decisões**
- Derivar o aviso do `localStorage` em vez de o guardar em estado: um aviso
  transiente perde-se em reload/re-render e não é verificável; derivado, o estado
  é o próprio armazenamento (uma única fonte de verdade).
- Sem botão de dispensar: o pendente continua por sincronizar, logo esconder o
  aviso seria mentir ao utilizador. O caminho é reconciliar.
- Intervalo só com o painel aberto (não um tick global): nada corre quando não é
  preciso.

**Commit**: `fix(planta): aviso de pendentes derivado do armazenamento e idade do conflito viva` (feature + testes)

**Gates**: frontend `tsc` limpo, **265/265** (262 + 3), build ok, lint sem warnings.

**Verificação (browser, Chrome real)**
- #3: com os PUT da planta bloqueados, editar o Magusto deixa
  `sf:planta-pendente:magusto`; ao mudar para o outro evento aparece
  «Edições por sincronizar noutros eventos: Magusto. Abre o evento para reconciliar.»
  com botão «Ir para Magusto»; **sobrevive a F5**; depois de desbloquear e clicar
  no botão, o evento é reconciliado (servidor recebe a mesa), o banner desaparece e
  a chave pendente é removida. Screenshots `pendentes-1-outro-evento.png`,
  `pendentes-2-reload.png`, `pendentes-3-reconciliado.png`.
- #4: com o painel de conflito aberto (edição pendente + planta alterada «noutro
  dispositivo»), a idade vai de «(há instantes)» para «(há 2 min)» com avanço do
  relógio da página; «Recarregar» fecha o painel e remove o pendente. Screenshots
  `conflito-idade-0.png`, `conflito-idade-2min.png`.
- Sem `pageerror`; documento do Magusto reposto no fim (conteúdo original). O
  browser com relógio virtual precisa de `clock.fastForward` para o debounce de
  800 ms disparar.

---

## 2026-10-19 — Rótulos acessíveis sem prefixo duplicado (dívida #11)

**Objectivo**: leitores de ecrã ouviam «Mesa Mesa A, 8 lugares» / «Zona Zona 1» no
editor de planta, porque o nome já inclui o prefixo.

**Feito**
- `rotuloAcessivel(prefixo, nome)` em `lib/planta.ts`: devolve o nome tal como está
  quando começa já pelo prefixo **como palavra inteira** (`mesa ` / igual), senão
  prefixa; nome vazio devolve só o prefixo; comparação sem maiúsculas nem espaços
  nas pontas. «Mesalina» continua a receber o prefixo.
- `admin/page.tsx`: `aria-label` da mesa e da zona passam a usar o helper (o da
  mesa mantém lugares e o ângulo).
- 5 testes novos (nome-com-prefixo, sem-prefixo, maiúsculas/espaços, vazio,
  quase-prefixo).

**Decisões**
- Lógica no helper testável em vez de condicional no JSX (regra do projecto:
  lógica não-UI fora do componente).
- Prefixo exigido como palavra inteira para não deixar nomes como «Mesalina» sem
  contexto; um `startsWith` simples teria esse defeito.

**Commit**: `fix(a11y): rotulo acessivel sem prefixo duplicado` (feature + docs)

**Gates**: frontend `tsc` limpo, **262/262** (257 + 5), build ok, lint sem warnings.

**Verificação (browser)**: Chrome real em `festa-teste-2026` — `aria-label` agora
`"Mesa A, 8 lugares"`, `"Mesa B, 8 lugares"`, `"Mesa C, 8 lugares"`, `"Zona 1"`,
sem erros de página.

---

## 2026-10-19 — Rotação de mesas (graus)

**Objectivo**: roadmap prioridade baixa #9 — mesas não alinhadas com a grelha.

**Feito**
- **Backend**: `MesaPlantaDto.rotacao` opcional (`@IsInt`, `@Min(0)`, `@Max(359)`).
  Plantas antigas não o têm e assume-se 0; o serviço grava as mesas como vêm (sem
  normalização por mesa), por isso basta o DTO.
- **lib**: `Mesa.rotacao` obrigatório (default 0 em `criarMesa`), `normalizarRotacao`
  (redonda e em módulo 360, aceita negativos), `PASSO_ROTACAO = 45`; `parsePlanta`
  lê e normaliza; `renderSvgPlanta` envolve **só a forma** em
  `<g transform="rotate(a x cy)">` — o rótulo fica direito.
- **admin**: a mesa passou a ter um `<span aria-hidden>` com a forma (bg/borda) que
  roda, com o nome/lugares por cima **sem** rodar. Para o ângulo ser visível no
  canvas, a mesa quadrada desenha 85% da altura (igual ao rectângulo 1:0.85 do
  SVG); a redonda é invariante. Controlos: input 0–359 (passo 45) e botões −45/+45;
  atalhos `r` (roda) e `Shift+R` (roda ao contrário); duplicar copia o ângulo.
- Bug corrigido durante a verificação: o `preventDefault` do `pointerdown` impedia
  o foco, logo os atalhos de teclado (setas, `Delete`, `r`) só funcionavam depois
  de `Tab`. O clique passa a dar foco explícito (`focus({preventScroll:true})`).
- Testes: 6 do DTO no backend (compatibilidade, limites, decimais, não numérico);
  6 na lib (normalização, `criarMesa`, `parsePlanta`, `moverMesa` preserva,
  SVG roda só a forma, sem rotação não emite `<g>`).

**Decisões**
- Graus inteiros 0–359 no próprio documento da mesa; **não** se guarda a matriz de
  transformação nem se usam radianos (export legível, JSON estável).
- Rodar a forma e não o rótulo: um plano com nomes inclinados é ilegível.
- A mesa quadrada passou a ser um rectângulo 1:0.85 também no canvas — antes era
  um quadrado, divergindo do SVG; agora canvas e export coincidem.
- `rotacao` fica no payload dos clientes novos; um cliente antigo que não o envie
  grava mesas sem `rotacao` (tolerado no parse, que assume 0).

**Commits**
- `0588f4a feat(planta): rotacao da mesa no DTO (0-359 graus, opcional)`
- `934e12a feat(planta): rotacao de mesas (0-359 graus)`
- `docs: registar rotacao de mesas` (PLAN.md + este)

**Gates**: backend `tsc` limpo, **404/404** (398 + 6), build ok, lint 4 warnings
pré-existentes; frontend `tsc` limpo, **257/257** (251 + 6), build ok, lint sem
warnings.

**Verificação (browser)**
- Playwright + Chrome real em `festa-teste-2026`: Mesa A → quadrada + 45°: bbox da
  forma passa de **76×64,6** (rectângulo) para **99,4×99,4** (losango) — a rotação
  é mesmo aplicada no canvas; `style="... rotate(45deg)"`; rótulo com
  `transform: none` (direito); `aria-label` ganha «rodada 45 graus».
- Botões ±45°: 45 → 90 → 45. Teclado: Mesa B `r` → 45°, `Shift+R` → 0°.
- Sem `pageerror` nem `console.error`.
- Estado do evento reposto no fim (3 mesas redondas `rotacao: 0`, 1 zona, 25×15 m)
  via API; screenshots `rotacao-mesa-45.png` e `rotacao-mesa-final.png`.
- Nota: a 1.ª corrida do script falhou por assumir o baseline limpo (a corrida
  anterior tinha deixado a Mesa A quadrada/45) — os testes de UI que dependem de
  mudança de estado precisam de repor o baseline primeiro.

**Pendente**: push dos commits locais — só com autorização explícita. O rótulo
acessível duplicado («Mesa Mesa A», «Zona Zona 1») ficou registado como dívida #11.

---

## 2026-10-19 — Dimensões reais da planta (metros) e export à escala

**Objectivo**: roadmap prioridade baixa #10 — dimensões reais em metros para
impressão à escala.

**Feito**
- **Backend**: `DimensoesPlantaDto` (`larguraM`/`alturaM`, `@IsNumber({maxDecimalPlaces:1})`,
  `@Min(1)`, `@Max(200)`) opcional em `GuardarPlantaDto`; `normalizarDimensoes`
  (clamp 1–200, arredonda a 0.1, `null` se inválido); `lerFloorPlan` devolve
  `dimensoes`; `obterPlanta`/409/callback só a incluem quando existem (mantém os
  `toEqual` antigos verdes); `guardarPlanta` faz merge
  `dto.dimensoes ? normalizar : atual.dimensoes` — **preserva** as dimensões
  quando o payload as omite.
- **Frontend**: `Dimensoes` no `DocumentoPlanta` + `normalizarDimensoes`,
  `proporcaoPlanta` (fallback 16/9), `dimensoesExport` (100 px/m, cap 6000 px por
  lado), `formatarMetros` (vírgula, 1 decimal); `parseDocumentoPlanta` lê
  dimensões; `renderSvgPlanta` usa `viewBox "0 0 100 H"` com `H = 100·alturaM/larguraM`
  (unidades isotrópicas: círculos continuam círculos) e desenha barra de escala
  (`larguraM/4`) + legenda `larguraM × alturaM`; `admin/page.tsx` com inputs
  Largura/Altura (guardar em `onBlur`/Enter), canvas com a proporção real e export
  com `larguraPx/alturaPx` do helper; dimensões viajam no save pendente/offline e
  no caminho de conflito.
- Testes: 8 novos no backend (4 DTO + 4 serviço: obter, gravar, preservar,
  409 com dimensões); 13 novos no frontend (helpers, parsing, SVG com/sem
  dimensões e barra de escala).

**Decisões**
- Dimensões dentro do documento da planta (não em `settings`): viajam com
  import/export local e com o 409, e mantêm-se coerentes com as mesas.
- Serviço preserva quando omitidas — evita que arrastar uma mesa (payload sem
  dimensões) as apague e mantém compatibilidade com clientes antigos.
- Ao sair de um campo de dimensão sem o par completo, repõe-se **só o campo
  inválido** (o outro mantém-se para o utilizador completar o par). Descoberto na
  verificação: a primeira versão repunha ambos e tornava impossível preencher os
  dois campos por tabulação.
- Barra de escala com 25% da largura (= `larguraM/4`) para caber em qualquer
  proporção; sem dimensões o export mantém-se quadrado a 1600 px.

**Commits**
- `8faebf7 feat(planta): dimensoes reais em metros no documento da planta`
- `c1d78f6 feat(planta): dimensoes reais em metros com export a escala`
- `docs: registar dimensoes reais e export a escala` (PLAN.md + este)

**Gates**: backend `tsc` limpo, **398/398** (390 + 8), build ok, lint 4 warnings
pré-existentes (o de `event.service` mudou da linha 365 para 385); frontend `tsc`
limpo, **251/251** (238 + 13), build ok, lint sem warnings.

**Verificação (browser)**
- Playwright + Chrome real contra `festa-teste-2026`: 25×15 → `PUT ... /planta`
  200; canvas `aspect-ratio: 1.66667 / 1`; export PNG lido no IHDR = **2500×1500**
  (100 px/m); após reload inputs 25/15; sem `pageerror` nem `console.error` (401
  pré-login do refresh ignorado).
- Preservação confirmada por API: `PUT` com `{mesas:[], zonas:[], version}` (sem
  `dimensoes`) devolveu as dimensões guardadas intactas (`25×15`).
- Screenshots: `planta-dimensoes-ui.png` e `planta-dimensoes.png` em
  `C:\Users\smpsa\AppData\Local\Temp\opencode\shots`.

**Incidente e recuperação**
- O teste de preservação acima enviou `mesas: []`, **apagando as 3 mesas** do
  evento de teste. Recuperadas a partir da auditoria (`GET /api/audit/:id`, campo
  `after` do último `PLANTA`, versão 5) e restauradas via `PUT`: 3 mesas (Mesa
  A/B/C) + Zona 1 + `25×15` (versão final 7). Sem perda de dados.
- Lição: nos testes por API, reenviar sempre o documento lido — nunca um payload
  mínimo — e verificar a auditoria antes de escrever.

**Pendente**: push dos commits locais — só com autorização explícita. A lógica de
`guardarDimensoesPlanta` (repõe o campo inválido) vive no componente e não tem
teste unitário; coberta só pela verificação no browser.

---

## 2026-10-19 — Aviso de sobreposição de zonas + limite 100

**Objectivo**: roadmap prioridade média #6 e #7.

**Feito**
- `planta.ts`: `paresDeSobreposicao(zonas, limiar = 0.2)` devolve pares com a
  fracção da **menor** zona coberta; encostar (interseccção 0) e sobreposições
  abaixo de 20% não contam.
- `admin/page.tsx`: `useMemo` com nomes dos pares; aviso `text-amber-400` sob a
  planta (mesmo padrão do aviso de nomes duplicados). Só avisa — não bloqueia.
- `MAX_ZONAS_PLANTA` 50 → 100: constante exportada no `planta.dto.ts`
  (`@ArrayMaxSize`) e usada no `slice` do serviço; frontend já a importava da
  lib. Teste do DTO passou a rejeitar 101.
- Testes: 6 novos em `planta.test.ts` (separadas, encostadas, 15% abaixo do
  limiar, 25% detectada, contida dá fracção 1, limiar personalizado).

**Decisões**
- Limiar sobre a menor zona (não sobre a união): é o que distingue "toca ao
  arrastar" de "uma zona cobre metade da outra".
- Sem validação no backend: sobreposição pode ser intencional; 400 impediria
  layouts legítimos.

**Commits**
- `933c2b3 feat(backend): aumentar o limite de zonas da planta para 100`
- `de17636 feat(frontend): avisar sobre sobreposicao significativa de zonas`
- `docs: registar o aviso de zonas e o limite de 100` (PLAN.md + este)

**Gates**: backend `tsc` limpo, 390/390, build ok, lint 4 warnings pré-existentes;
frontend `tsc` limpo, **238/238**, build ok, lint sem warnings.

**Verificação (browser)**
- Playwright + Chrome real contra `festa-teste-2026`: 1 zona antes; "Adicionar
  zona" 2× → 3 zonas e aviso `Zonas sobrepostas: Zona 1 × Zona 2; Zona 1 ×
  Zona 3; Zona 2 × Zona 3. Confirma se é intencional.`
- Sem `pageerror` nem `console.error` (401 pré-login do refresh ignorado).
- Screenshot: `C:\Users\smpsa\AppData\Local\Temp\opencode\shots\zonas-sobrepostas.png`
- **Sem artefactos no servidor**: as zonas novas só existiram em estado local —
  GET da planta e auditoria confirmam `version: 4` e última escrita `PLANTA` às
  13:21 (antes do teste). Nada a limpar no evento.

**Pendente**: push dos commits locais — só com autorização explícita.

---

## 2026-10-19 — Auditoria com `before` no PUT da planta

**Objectivo**: roadmap prioridade média #4 (dívida #1) — o `AuditInterceptor`
grava só `after`; nos PUT da planta não se sabe o que mudou.

**Feito**
- `audit.interceptor.ts`: exporta `AUDIT_BEFORE` (símbolo) e
  `definirAuditBefore(req, antes)`; no branch de sucesso lê `req[AUDIT_BEFORE]`
  e passa `before: resumoResposta(...)` — mesmo corte de >8000 chars do `after`.
- `event.service.ts.guardarPlanta`: 4º parâmetro opcional
  `antesDeGravar?(anterior)` invocado **depois** da checagem de `version` (não
  corre em 409/404) com `{ mesas, zonas, version }` do `lerFloorPlan`.
- `event.controller.ts`: passa callback que arquiva o snapshot no `req`.
- Testes: 3 no spec do serviço (callback com estado anterior; não corre em 409;
  não corre em 404) + novo `audit.interceptor.spec.ts` (grava `before`+`after`,
  `before` ausente mantém comportamento antigo, resumo corta resposta extensa).

**Decisões**
- **Callback em vez de `@Inject(REQUEST)`/AsyncLocalStorage/símbolo na
  resposta**: o serviço não tem acesso ao `req`; o controller (que já tinha
  `@Request() req: any`) faz o stash. Evita mudar lifetimes DI, `enterWith`
  frágil ou segundas leituras na BD.
- Chave `Symbol` em vez de propriedade string: não aparece em `JSON.stringify`
  nem em logs do pedido.
- `record()` directo (padrão `catalog.service`) **não** usado aqui — duplicaria
  o registo do interceptor para esta rota.
- Só o branch de sucesso grava `before`: em 409/404 o serviço nem chega a
  invocar o callback, logo não há estado anterior para guardar.

**Commits**
- `e9347fa feat(backend): auditar o estado anterior no PUT da planta`
- `docs: registar o before/after no PUT da planta` (PLAN.md + este)

**Gates (backend)**: `tsc` limpo; `vitest` **390/390**; `build` ok; `lint` só os
4 warnings pré-existentes (nenhum novo).

**Pendente**: push dos commits locais — só com autorização explícita.

---

## 2026-10-19 — Feedback visual no export PNG

**Objectivo**: roadmap prioridade alta #3 (dívida #7) — o export era silencioso:
se `Image.onload` falhasse (ou `getContext`/`toBlob` devolvesse nulo), o botão
não fazia nada.

**Feito**
- Novo estado dedicado `exportarEstado` (`'' | 'a-exportar' | 'erro'`) — não
  sobrecarrega `plantaSync`, que continua a significar "sincronização com o
  servidor".
- `exportarPlantaPng` reescrito como `async` com `Promise`: `img.onerror`,
  `getContext('2d')` nulo e `toBlob` nulo passam a cair num `try/catch` real.
  `URL.revokeObjectURL` do SVG fica num `finally`.
- Botão "Exportar PNG" desactivado durante o export; aviso `A exportar…` e erro
  `Falha ao exportar a PNG — tenta de novo` na linha de estado.

**Verificação (browser, Playwright + Chrome real)**
- Sucesso: download `planta-festa-teste-2026.png` com a nova implementação.
- Erro: `Image.onerror` forçado → mensagem visível. `PAGE_ERRORS: 0`.

**Commits**
- `05d8536 feat(frontend): feedback visual no export PNG da planta`
- `docs: registar o feedback do export PNG` (PLAN.md + este)

**Gates (frontend)**: `tsc` limpo; `vitest` 232/232; `lint` sem warnings;
`build` OK.

---

## 2026-10-19 — Undo para zonas da planta

**Objectivo**: roadmap prioridade alta #2 (dívida #2) — apagar uma zona era
irreversível; o snapshot `{mesas, zonas}` já existia mas só as operações de mesa
(o `auto-organizar` e o `limpar`) ofereciam undo.

**Feito**
- `adicionarZonaPlanta`, `removerZonaPlanta` e `editarZonaPlanta` tiram o
  snapshot **antes** de alterar e chamam `oferecerUndo` **depois**
  (`definirDocumento` limpa o undo, como já faziam as restantes operações).
- Labels: `Zona adicionada` / `Zona removida` / `Zona editada` — o banner e o
  botão "Desfazer" já eram genéricos, sem mudança de UI.

**Notas**
- Editar o nome a teclar oferece undo por tecla (desfaz a última alteração);
  limitação da arquitectura actual (limpa-oferece), documentada no `PLAN.md`.

**Commits**
- `c6a61c0 feat(frontend): undo para as operacoes de zona da planta`
- `docs: registar o undo das zonas da planta` (PLAN.md + este)

**Gates (frontend)**: `tsc` limpo; `vitest` 232/232; `lint` sem warnings;
`build` OK.

---

## 2026-10-19 — Fluxo de pendente da planta: testes do efeito

**Objectivo**: roadmap prioridade alta #1 — testar o **efeito** que chama
`decidirPlantaRemota` (antes só havia testes da decisão em si).

**Feito**
- Novo helper puro `resolverPlanoCargaPlanta` (`frontend/src/lib/planta.ts`):
  entrada `{editadoDesdeCarga, pendente, remoto, local}` → plano discriminado
  (`aplicar` / `ignorar` / `oferecer-importacao` / `conflito-pendente` /
  `retomar-pendente`) com o payload completo (mesas, zonas, `version`,
  `pendenteTs`).
- O efeito de carga em `admin/page.tsx` deixou de decidir: só **aplica** o plano
  (refs, estado, `localStorage`). Semântica preservada ramo a ramo — incluindo que
  `retomar` reenvia as **locais** com a **versão do servidor** e que `conflito`
  mostra as **remotas** com o `pendenteTs`.
- 5 novos testes em `planta.test.ts` cobrem os 5 ramos + zonas pendentes no
  retomar.

**Decisão**: sem teste RTL da página (4254 linhas, dependências de auth/eventos) —
o projecto segue a convenção de helpers puros testáveis; o efeito ficou com
mapeamento mecânico.

**Commits**
- `840b171 refactor(frontend): extrair o plano de carga da planta para helper puro testado`
- `docs: registar os testes do fluxo de pendente da planta` (PLAN.md + este)

**Gates (frontend)**: `tsc` limpo; `vitest` **232/232** (antes 227); `lint` sem
warnings; `build` OK.

**Pendente**: restart do opencode para validar o MCP `cdt`.

---

## 2026-10-19 — Correcção CSP em dev (hidratação)

**Objectivo**: resolver a dívida #10 do `PLAN.md` — o frontend em `npm run dev`
ficava inerte porque a CSP bloqueava o `eval` do webpack e o React não hidratava.

**Feito**
- `next.config.js`: `script-src` passa a incluir `'unsafe-eval'` **só quando
  `!isProd`**; produção mantém `'self' 'unsafe-inline'` (estrito).
- Verificação end-to-end: backend (`:3000`) + frontend dev (`:3001`); Playwright
  **sem `bypassCSP`** → `HIDRATADO: true`, sem erro de CSP/eval. (1 erro benigno:
  `401` pré-login em `/api/auth/refresh`.)
- Headers confirmados por `curl` nos dois modos: **dev** `script-src 'self'
  'unsafe-inline' 'unsafe-eval'`; **prod** (`next start`) `script-src 'self'
  'unsafe-inline'` — produção fica estrita, como pretendido.

**Gates (frontend)**
- `tsc --noEmit` limpo; `vitest run` 227/227; `lint` sem warnings; `build` OK.

**Commits**
- `frontend/next.config.js` (fix) + `PLAN.md`/`PROGRESS.md` (docs)

**Pendente**
- Restart do opencode para validar o próprio MCP `cdt`.

---

## 2026-10-19 — Teste visual (Playwright)

**Objectivo**: validar visualmente o editor da planta sem o MCP `cdt` (que só
carrega com restart do opencode), usando Playwright (já instalado para e2e).

**Feito**
- Login automático → `/admin` → tab Planta → evento `festa-teste-2026`.
- Criadas 3 mesas e 1 zona; arrastada Mesa A para dentro da zona.
- Auto-organizar por zonas; export PNG capturado como download real.
- Verificação programática na BD: `floorPlanVersion` subiu a 4; Mesa A dentro da
  Zona 1 (pertença derivada correcta); Mesas B/C sem zona → faixa no topo (y=6);
  export = PNG válido 1600×1600 (98.996 bytes).

**Descoberta (registada no `PLAN.md`, dívida #10)**
- A **CSP bloqueia a hidratação em dev**: `script-src 'self' 'unsafe-inline'` sem
  `'unsafe-eval'`, mas o webpack em dev usa `eval-source-map` → bundle bloqueado →
  React não hidrata → frontend inerte em qualquer browser em `npm run dev`. O teste
  usou `bypassCSP: true`. Produção (sem eval) não é afectada.

**Decisões tomadas**
- Validar via Playwright em vez de esperar pelo `cdt` — mesmo objectivo, ferramenta
  já disponível. O `cdt` continua por validar em si.
- Teste poluiu `festa-teste-2026` (aceite): 3 mesas + 1 zona, versão 4.

**Commits**
- (este) `docs: registar resultado do teste visual da planta`

**Gates**
- Só docs; sem alterações ao código da app.

**Pendente**
- Decidir se a CSP em dev deve permitir `unsafe-eval` (só em desenvolvimento).
- Restart do opencode para validar o próprio `cdt`.

---

## 2026-10-19 — Verificação de arranque + descobertas de ambiente

**Objectivo**: verificar se a app arranca contra a BD real e apurar riscos antes
do teste visual da planta (MCP `cdt`).

**Feito (tudo read-only)**
- Backend arranca: `Nest application successfully started`, `/api/health` → 200,
  `/api/health/ready` → 200, `/api/docs` → 200.
- Frontend arranca na 3001; `/auth/login` → 200; `/` e `/admin` → 307 →
  `/auth/login?from=…` → 200.
- DB: Postgres remoto (Neon, us-east-2); migração `FloorPlanZonas1790500000000`
  aplicada; conta `BOOTSTRAP_ADMIN_EMAIL` existe (35 utilizadores).
- Arranque **não mutou dados**: `AUDIT_SYSTEM_2H=0`, `AUDIT_QUALQUER_2H=0`; único
  `@Cron` corre às 3AM (`cleanupExpiredTokens`).

**Descobertas (registadas no `PLAN.md`)**
- **SWC do frontend truncado**: 18,4 MB instalados vs 148,4 MB esperados
  (`dist.unpackedSize`); cai para WASM. Corrigir reinstalando
  `@next/swc-win32-x64-msvc@15.5.24`.
- **Cron `cleanupExpiredTokens` não corre em produção**: 322 refresh tokens
  expirados há >1 dia, 187 revogados há >30 dias. Suspeita: serverless sem
  processo persistente.
- **`/health/ready` devolve 200 com Redis unhealthy** (corpo diz `"unhealthy"`):
  bug de contrato, devia ser 503.
- **Realtime funciona sem Redis** numa só instância (emissão local directa).

**Decisões tomadas**
- Não corrigir o `/ready` nem o cron nesta sessão — primeiro decidir o alvo do
  teste visual (o teste escreve `floorPlan` na Neon partilhada).
- Reinstalar o SWC **depois** do teste visual (não misturar variáveis).

**Commits**
- (este) `docs: registar descobertas da verificacao de arranque`

**Gates**
- Só docs; sem alterações ao código da app. BD apenas com `SELECT`.

**Decisões (2026-10-19, após revisão)**
- `/health/ready` a devolver 200 com dependência unhealthy: **não corrigir agora**
  — fica como dívida técnica (row 9 do `PLAN.md`).
- Teste visual da planta: **aceite polir evento existente**, usando o evento
  `festa-teste-2026` (é claramente de teste; único par viável com `magusto`).
- Reinstalar `@next/swc-win32-x64-msvc`: **depois** do teste visual.
- `d1ee9f4` fica local, sem push.

**Pendente**
- Teste visual da planta via `cdt` — requer restart do opencode (MCP só carrega no
  arranque) + backend/frontend a correr + login admin manual na janela do Chrome.
- Reinstalar `@next/swc-win32-x64-msvc@15.5.24` (ficheiro truncado).
- Confirmar se o cron corre em produção; se não, mover para cron externo (`/api/cron/*`).

---

## 2026-10-14 — Planta: zonas + export

**Objectivo**: zonas da sala com pertença de mesas + exportar planta como
imagem, em 4 commits.

**Feito**
- Backend: `floorPlan` passa de array para documento `{ mesas, zonas }`;
  `ZonaPlantaDto`; migração `1790500000000-FloorPlanZonas`; leitura defensiva do
  formato antigo; 409 devolve zonas.
- Frontend puro: helpers de zonas (`criarZona`, `moverZona`, `redimensionarZona`,
  `zonaContemPonto`, `zonaPrincipal`, `agruparMesasPorZona`), `parseDocumentoPlanta`,
  `reorganizarMesasComZonas`, `renderSvgPlanta` + `escaparXml`.
- UI: criar/mover/redimensionar/renomear/colorir zonas; pertença derivada;
  pendente/localStorage/409 transportam o documento.
- Export PNG, auto-organizar por zonas, QRs "Agrupar por: zona".

**Decisões tomadas**
- `w=0`/`h=0` rejeitados no DTO (`@Min(1)`) — zonas degeneradas não têm área.
- Mesas sem zona no auto-organizar → faixa no topo (altura ≤ 40%).
- `PlantaPendente` estendido para incluir `zonas` — sem isto, edições de zona
  perder-se-iam num 409/offline.

**Commits**
- `42b0574` feat(planta): guardar zonas no documento da planta
- `539dd67` feat(planta): helpers puros de zonas, documento e export SVG
- `922db4c` feat(planta): UI para desenhar zonas do salao
- `a14de17` feat(planta): exportar PNG, auto-organizar por zonas e QRs por zona

**Gates**
- Backend: tsc limpo, 384 testes, build ok, lint só com warnings pré-existentes.
- Frontend: tsc limpo, 227 testes, build ok, lint 0.

**Pendente**
- Verificar drag em tablet (sem browser nesta sessão).
- Undo para zonas.
- Testes de integração do fluxo de pendente.

---

## 2026-10-14 — Planta: sincronização com o servidor

**Objectivo**: persistir a planta no backend com optimistic locking e resolver conflitos.

**Feito**
- Backend: `floorPlan` jsonb + `floorPlanVersion`; `GET/PUT /events/:id/planta` (MANAGEMENT_ROLES); 409 com `{message, mesas, version}`; filtro propaga extras; CORS com `PUT`.
- Frontend: `ApiError.body`; `getPlanta`/`guardarPlanta`; carrega da API com fallback localStorage; grava com debounce 800ms; banner 409; importação local.
- Isolamento por evento, guard pós-await, deps `[plantaEventoId, plantaShortCode]`, flush de save pendente.
- Corrida de carga fechada (`plantaEditadaDesdeCargaRef`).
- Pendente por evento: `sf:planta-pendente:<shortCode>` com `{mesas, version, ts}`.
- Distinção rede vs conflito real: `retomar-pendente` vs `conflito-pendente`.
- Idade do pendente no banner; limpeza de órfãos.

**Decisões tomadas**
- Opção A (coluna jsonb) em vez de tabela relacional.
- Nomes duplicados → aviso + descarte.
- Conflitos → 409 + reconciliação.
- Permissões → organizer/superadmin.

**Commits**
- `9de8847` fix(planta): limpar undo ao trocar de evento e travar gravação cruzada
- `964713c` feat(planta): persistir planta de mesas no evento (jsonb + optimistic locking)
- `0b0b0a5` feat(planta): sincronizar planta com o servidor (debounce, 409 e importacao local)
- `6003713` fix(planta): isolar sincronizacao por evento (guard pos-await, deps por shortCode, flush de save pendente)
- `9c118a8` fix(planta): fechar corrida de carga e sinalizar edicao de evento anterior nao gravada
- `7852618` fix(planta): persistir edicao por sincronizar por evento
- `7b01d11` fix(planta): timestamp no pendente, idade no aviso e limpeza de orfaos
- `50a873b` fix(planta): distinguir conflito real de falha de rede no pendente

**Gates**
- Backend: 374 testes (na altura).
- Frontend: 187 testes (na altura).

---

## 2026-10-13 — Planta: drag & drop

**Objectivo**: editor visual de disposição das mesas.

**Feito**
- `lib/planta.ts` com helpers de geometria.
- Tab "Planta" no `/admin`: Pointer Events, percentagens, teclado.
- Auto-organizar, undo.

**Decisões tomadas**
- Posições em percentagem (0–100).
- `plantaEstadoRef` como fonte síncrona.
- Undo com snapshot em `useRef` + timer.

**Commits**
- `e4736c8` feat(planta): helpers de geometria das mesas
- `5fe982b` feat(admin): editor de planta das mesas com drag e drop
- `c3db319` fix(admin): gravar posicao no drag, imprimir a partir da planta

---

## 2026-10-13 — Lugares por mesa + QRs em lote

**Objectivo**: gerador de QRs por mesa em lote e lugares por mesa.

**Feito**
- Helpers para lotes/lugares; impressão A4 paginada; "aplicar a todas".
- Persistência localStorage.

**Decisões tomadas**
- Nomes de mesa codificados no URL.
- Intervalos só com inteiros válidos.

**Commits**
- `7c46b70` feat(mesa-qr): helper de lotes de mesas
- `a93c9f9` feat(admin): gerador de QRs por mesa em lote
- `f65c2b5` feat(qr-lote): helpers de lugares por mesa
- `a04bb8a` feat(admin): lugares por mesa no gerador de QRs

---

---

## 2026-10-11 — Melhorias #1–#10 + dropdown

**Objectivo**: entregar o conjunto de melhorias de UX/operação (#1 a #10).

**Feito**
- Backend #1/#3/#6/#8 + auditoria.
- POS #4/#5/#7, caixa #8, cozinha (stock baixo + rejeitar), dropdown qr-order.
- `color-scheme: dark`, popup de `<select>` em dark.

**Decisões tomadas**
- Helper `reporStockEmTransacao` partilhado entre `order.service` e `kitchen.service`.
- Transferência de saldo: `CANCEL` na origem, `LOAD` no destino, numa transação.
- `color-scheme: dark` global em `globals.css`.

**Commits**
- `7179aea` refactor(backend): helper partilhado reporStockEmTransacao
- `e305d64` feat(catalog): ajuste manual de stock com registo de auditoria
- `97e213d` feat(balance): transferencia de saldo entre eventos + auditoria
- `eb7bb78` feat(frontend): helpers de ajuste de stock e transferencia de saldo
- `be66e90` feat(admin): reabastecer stock rapido, acerto manual e alerta de stock baixo
- `5228778` feat(cozinha): alerta de stock baixo e rejeicao de pedidos repoe stock
- `4518c3c` feat(pos): mesas, pagamento em dinheiro com troco e pedidos em aberto
- `f215455` feat(caixa): transferir saldo entre eventos
- `4100efe` fix(styles): popup nativa de select em dark
- `dd07d3d` fix(select): dropdown qr-order
- `d3b6d32` feat: dropdown evento custom

**Pendente**
- Auditoria sem `before` — registado como dívida #1 no `PLAN.md`.

---

## Template para nova entrada

```markdown
## AAAA-MM-DD — <título curto>

**Objectivo**: <uma frase>

**Feito**
- ...

**Decisões tomadas**
- ... (só as não-óbvias)

**Commits**
- `<hash>` <tipo>(<área>): <descrição>

**Gates**
- Backend: <resultado>
- Frontend: <resultado>

**Pendente**
- ...
```
