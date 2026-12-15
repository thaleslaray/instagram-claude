// 0.12.0: as regras de resposta automática do webhook com fila (Worker da pasta `webhook-fila/`), que respondem 24 h com o Mac
// desligado. Sete ferramentas, todas falando com as rotas de administração do Worker (Bearer + assinatura HMAC):
// - leitura livre: ig_listar_regras, ig_disparos_das_regras;
// - escrita SEMPRE pelo formulário do app (como a configuração da 0.10.0; só existem onde o app abre formulário): ig_criar_regra,
//   ig_editar_regra, ig_apagar_regra e ig_enviar_token_ao_webhook (a primeira vez que o Worker recebe o token do Instagram);
// - ig_pausar_regras: PARAR age na hora, sem formulário ("para o robô" tem de funcionar em qualquer app); religar exige o formulário.
// Várias contas: um Worker serve todas. A regra tem `contas` (uma ou mais), o `conta` das leituras e da pausa é opcional (sem ele, todas) e o
// formulário nomeia as contas de que se trata. O token de cada cliente vai ao Worker de uma vez por ig_enviar_token_ao_webhook.
// O formulário é enxuto (0.8.2): o gatilho, a mensagem exata, os botões com a URL inteira e as travas; nenhum número interno.
// Texto de DM nunca passa por aqui: o histórico do Worker guarda quem, quando e o resultado, não o que a pessoa escreveu.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Previa } from "../confirmacao.ts";
import { mensagemSemToken } from "../cofre.ts";
import { ehExtensao } from "../config.ts";
import { arrobaOuId, listaDeContas, resolverConta } from "../contas.ts";
import { clienteTemFormulario, registrarEscrita, registrarLeitura, respostaJson } from "../respostas.ts";
import { avisoDeWorkerAtrasado } from "../versao-do-worker.ts";
import { FRASE_SEM_SENHA_DE_ADMIN, fraseDeConfiguracaoDoWebhook } from "../webhook-fila.ts";
import { mensagemSemFormulario } from "../escrita.ts";
import { executarEscritaDireta } from "../escrita-direta.ts";
import type { Contexto } from "../contexto.ts";
import {
  AcaoSchema,
  blocosDaRegra,
  chamarAdmin,
  coletarTokensParaOWorker,
  conferirEdicao,
  conferirRegra,
  contasEmTexto,
  contasParaOWorker,
  enviarTokenAoWebhook,
  type EstadoDoWorker,
  FRASE_WORKER_ANTIGO,
  fraseDoGatilho,
  fraseDoDisparo,
  fraseDoProblema,
  GatilhoSchema,
  lerEstadoDoWorker,
  avisoDaVersaoDoWorker,
  motivoDoPulo,
  RegraIdSchema,
  resolverContasDaRegra,
  rotulosDeContas,
  resumoDaRegra,
  rotulosEmTexto,
  soMarca,
  TravasSchema,
  verboDaRegra,
  webhookParaRegras,
  type DadosDaRegra,
  type DisparoDoWorker,
  type MudancasDaRegra,
  type RegraDoWorker,
  type WebhookPronto,
} from "../regras.ts";

const RegraSchema = z.object({
  id: z.string(),
  nome: z.string(),
  ligada: z.boolean(),
  gatilho: z.looseObject({ tipo: z.string() }),
  acao: z.looseObject({}),
  travas: z.looseObject({}),
  resumo: z.string().describe("A regra em uma frase: quando dispara e o que faz"),
  criada_em: z.string(),
  disparos: z.number().int().describe("Quantas vezes a regra já disparou com sucesso (respostas enviadas e marcações)"),
  contas: z.array(z.string()).optional().describe("As contas (@) para as quais a regra vale: só dispara para eventos delas. Ausente: regra de antes das várias contas, vale para qualquer conta"),
});

const DESCRICAO_DAS_CONTAS = "Para quais contas a regra vale: o @, o ID ou o nome do cliente de cada uma (um cliente com várias contas vale por todas). Obrigatório quando há mais de uma conta conectada; com uma só, é ela";

const listaDeNomes = (nomes: readonly string[]): string => (nomes.length > 1 ? `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}` : (nomes[0] ?? ""));

const AVISO_DO_TOKEN = "O Worker guarda uma cópia cifrada de cada token para responder com o Mac desligado: ative a verificação em duas etapas (2FA) na conta da Cloudflare, porque quem entra nela e conhece a senha de administração do Worker manda DM por estas contas.";

export function registrarRegras(server: McpServer, _base: Contexto): void {
  const opcoes = (ctx: Contexto, signal?: AbortSignal) => ({ ...(ctx.webhook?.fetch ? { fetch: ctx.webhook.fetch } : {}), ...(signal ? { signal } : {}) });
  const lerRegras = async (ctx: Contexto, web: WebhookPronto, signal?: AbortSignal) => chamarAdmin<{ pausado: boolean; pausadas?: string[]; regras: RegraDoWorker[] }>(web, { metodo: "GET", caminho: "/regras" }, opcoes(ctx, signal));
  const achar = (regras: RegraDoWorker[], id: string): RegraDoWorker => {
    const r = regras.find((x) => x.id === id);
    if (!r) throw new Error(`Não existe regra com o id ${id}. Veja os ids com ig_listar_regras. Nada foi alterado.`);
    return r;
  };

  // ================== leitura ==================
  registrarLeitura(
    server,
    "ig_listar_regras",
    {
      title: "Listar as regras de resposta automática",
      description:
        "Lista as regras de resposta automática que o Worker do webhook com fila executa (elas respondem DMs 24 h, com o Mac desligado): cada regra com `id`, `nome`, se está `ligada`, as `contas` para as quais vale, o `gatilho` (toque com payload exato, palavras na DM ou palavras num comentário), a `acao` (o texto exato, botões, cartão, respostas rápidas, ou só marcar; na regra de comentário, a mensagem no `privado` e as respostas `publico`), um `resumo` em uma frase, as `travas` (uma vez por pessoa, por hora, validade, só para quem) e quantas vezes já disparou. " +
        "Com `conta` (o @, o ID ou o nome do cliente), só as regras dessa conta; sem ela, as de todas. " +
        "Traz também se as regras estão `pausado` (todas) ou `contas_pausadas`, e o estado do Worker: o que ele tem de cada conta (se tem o token dela, quantas regras, quantas respostas na última hora) e o último problema. Leitura livre, sem formulário. " +
        "Só funciona com o webhook com fila ligado (endereço e token na configuração da extensão); sem ele a resposta diz como ligar. " +
        'Exemplos: "que respostas automáticas eu tenho?", "as regras do @loja", "a regra do preço está funcionando?", "o robô está pausado?".',
      inputSchema: z.strictObject({
        conta: z.string().max(100).optional().describe("Opcional: o @, o ID ou o nome do cliente de uma conta. Sem ela, as regras de todas as contas"),
      }),
      outputSchema: z.object({
        configurado: z.boolean(),
        pausado: z.boolean().optional().describe("true: TODAS as contas estão pausadas"),
        contas_pausadas: z.array(z.string()).optional().describe("As contas (@) pausadas uma a uma (quando a pausa geral está desligada)"),
        regras: z.array(RegraSchema),
        total: z.number().int(),
        administracao_configurada: z.boolean().optional().describe("false: falta o segredo de administração; dá para ler as regras, mas não criar, mudar nem pausar"),
        worker: z
          .object({
            token_do_instagram: z.object({ presente: z.boolean(), origem: z.string().nullable(), gravado_em: z.string().nullable() }).describe("Se o Worker tem token para responder, e de onde vem (das contas enviadas pelo conector, ou, no Worker de antes das várias contas, do segredo ou do token renovado). Nunca o valor"),
            contas: z
              .array(z.object({ conta: z.string(), cliente: z.string().optional(), regras: z.number().int(), usados_na_ultima_hora: z.number().int(), pausada: z.boolean() }))
              .optional()
              .describe("As contas que o Worker conhece (as que receberam token): quantas regras e quantas respostas na última hora cada uma tem. Cada conta tem o próprio teto por hora"),
            limite_global_por_hora: z.number().int().describe("O teto de respostas por hora, POR CONTA"),
            usados_na_ultima_hora: z.number().int(),
            ultimo_problema: z.object({ quando: z.string(), motivo: z.string(), frase: z.string().optional().describe("O motivo em português") }).nullable(),
          })
          .optional(),
        aviso: z.string().optional(),
      }),
    },
    async (args, mcp, ctx) => {
      const web = ctx.webhook ? await ctx.webhook.resolver() : ({ estado: "nao_configurado" } as const);
      if (web.estado !== "ok") {
        return respostaJson({ configurado: false, regras: [], total: 0, aviso: fraseDeConfiguracaoDoWebhook(web, ehExtensao()) });
      }
      await ctx.contas.esperar();
      const filtro = args.conta !== undefined && args.conta.trim() !== "" ? await resolverConta(ctx.contas, args.conta) : undefined;
      const [lista, estado] = await Promise.all([lerRegras(ctx, web, mcp.mcpReq.signal), lerEstadoDoWorker(web, opcoes(ctx, mcp.mcpReq.signal))]);
      const regras = filtro ? lista.regras.filter((r) => r.contas === undefined || r.contas.includes(filtro.id)) : lista.regras;
      const pausadas = (lista.pausadas ?? estado.pausadas ?? []).map((id) => contasEmTexto(ctx, [id]));
      const avisos: string[] = [];
      if (web.admin === undefined) avisos.push(web.adminProblema ?? `${FRASE_SEM_SENHA_DE_ADMIN} Dá para ler as regras, mas não criar, mudar, apagar nem pausar.`);
      if (estado.multicontas !== true && ctx.contas.contas.length > 1) avisos.push(`${FRASE_WORKER_ANTIGO} Enquanto isso, ele só responde com um token.`);
      if (lista.pausado) avisos.push("As regras estão PAUSADAS em todas as contas: nenhuma responde até religar (ig_pausar_regras com pausar false, pelo formulário).");
      else if (pausadas.length > 0) avisos.push(`As regras de ${listaDeNomes(pausadas)} estão PAUSADAS: religue com ig_pausar_regras (pausar false, com a conta, pelo formulário).`);
      if (!estado.token.presente) avisos.push("O Worker ainda não tem os tokens do Instagram: nenhuma regra consegue responder (só marcar). Peça \"manda os tokens para o Worker\" (ferramenta ig_enviar_token_ao_webhook).");
      else if (estado.token.renovado_ilegivel) avisos.push("O Worker tem token que não abre com a senha de administração dele (a senha mudou): peça \"manda os tokens para o Worker\" (ferramenta ig_enviar_token_ao_webhook).");
      if (estado.multicontas === true && estado.token.presente) {
        const noWorker = new Set((estado.contas ?? []).map((c) => c.id));
        const fora = ctx.contas.contas.filter((c) => !noWorker.has(c.id));
        if (noWorker.size === 0 && ctx.contas.contas.length > 0) avisos.push("O Worker ainda não tem os tokens das contas: envie-os com ig_enviar_token_ao_webhook.");
        else if (fora.length > 0) avisos.push(`${listaDeContas(fora)} ${fora.length === 1 ? "ainda não está" : "ainda não estão"} no Worker (conta nova ou token novo): envie os tokens com ig_enviar_token_ao_webhook.`);
      }
      const atrasado = avisoDeWorkerAtrasado(estado.versao);
      if (atrasado) avisos.push(atrasado);
      if (regras.length === 0) avisos.push(filtro ? `Nenhuma regra para ${arrobaOuId(filtro)} ainda.` : "Nenhuma regra criada ainda.");
      const porId = new Map(ctx.contas.contas.map((c) => [c.id, c] as const));
      return respostaJson({
        configurado: true,
        pausado: lista.pausado,
        ...(pausadas.length > 0 ? { contas_pausadas: pausadas } : {}),
        regras: regras.map((r) => ({ ...r, resumo: resumoDaRegra(r), ...(r.contas ? { contas: r.contas.map((id) => contasEmTexto(ctx, [id])) } : {}) })),
        total: regras.length,
        administracao_configurada: web.admin !== undefined,
        worker: {
          token_do_instagram: estado.token,
          ...(estado.contas && estado.contas.length > 0
            ? {
                contas: estado.contas.map((c) => {
                  const dela = porId.get(c.id);
                  const cliente = dela ? ctx.contas.clienteDaConta(dela) : null;
                  return { conta: contasEmTexto(ctx, [c.id]), ...(cliente ? { cliente } : {}), regras: c.regras, usados_na_ultima_hora: c.usados_na_ultima_hora, pausada: c.pausada };
                }),
              }
            : {}),
          limite_global_por_hora: estado.limite_global_por_hora,
          usados_na_ultima_hora: estado.usados_na_ultima_hora,
          ultimo_problema: estado.ultimo_problema ? { ...estado.ultimo_problema, frase: fraseDoProblema(estado.ultimo_problema.motivo) } : null,
        },
        ...(avisos.length > 0 ? { aviso: avisos.join(" ") } : {}),
      });
    },
  );

  registrarLeitura(
    server,
    "ig_disparos_das_regras",
    {
      title: "Histórico dos disparos das regras",
      description:
        "Lê o histórico do que as regras de resposta automática fizeram: para cada disparo, a regra, a `conta` (@) que recebeu, `quem` (o IGSID), `quando` (ISO UTC) e o `resultado` (`ok` enviou, `erro` com o `codigo` da Meta ou `sem_token`, `marcado` quando a regra só marcou, `pulado` quando a regra casou mas uma trava segurou, com o `motivo`). Cada disparo traz uma `frase` pronta em português (\"respondeu @maria no privado e em público\", \"pulado: já respondido\"). Nos disparos de comentário vêm também o `usuario` (@ de quem comentou), o `comentario_id` e como saiu cada resposta (`privado` e `publico`). Nunca traz o texto da DM nem do comentário. " +
        "Com `conta` (o @, o ID ou o nome do cliente), só os disparos dessa conta; sem ela, os de todas. " +
        "`depois_de` é o id do último disparo já visto (padrão 0, do começo); `limite` vai de 1 a 100 (padrão 50); se `tem_mais` vier true, chame de novo com `proximo`. O histórico fica 30 dias. Leitura livre, sem formulário. " +
        'Exemplos: "a regra do preço respondeu hoje?", "deu algum erro nas respostas automáticas do @loja?".',
      inputSchema: z.strictObject({
        conta: z.string().max(100).optional().describe("Opcional: o @, o ID ou o nome do cliente de uma conta. Sem ela, os disparos de todas as contas"),
        depois_de: z.number().int().min(0).default(0).describe("O id do último disparo que você já viu (0: do começo)"),
        limite: z.number().int().min(1).max(100).default(50).describe("Quantos disparos no máximo (1 a 100, padrão 50)"),
      }),
      outputSchema: z.object({
        configurado: z.boolean(),
        disparos: z.array(
          z.object({
            id: z.number().int(),
            regra_id: z.string(),
            regra: z.string().describe("O nome da regra na hora do disparo"),
            conta: z.string().optional().describe("A conta (@) que recebeu o evento. Ausente nos disparos de antes das várias contas"),
            quem: z.string().describe("O IGSID de quem recebeu"),
            quando: z.string(),
            resultado: z.enum(["pendente", "ok", "erro", "marcado", "pulado"]),
            frase: z.string().describe("O que aconteceu, em português: \"respondeu @maria no privado e em público\", \"pulado: já respondido\", \"erro no privado: ...\""),
            codigo: z.string().optional().describe("Em `erro`: o código da Meta (551, 100/2534014...), `rede`, `tempo` ou `sem_token`; nas regras de comentário, com o canal na frente (`privado:10/2534022`)"),
            motivo: z.string().optional().describe("Em `pulado`: por que a regra não respondeu (já respondido, comentário de resposta, limite de 750/h...)"),
            usuario: z.string().optional().describe("Regras de comentário: o @ de quem comentou"),
            comentario_id: z.string().optional().describe("Regras de comentário: o id do comentário"),
            privado: z.enum(["pendente", "ok", "erro"]).optional().describe("Regras de comentário: como saiu a resposta no privado"),
            publico: z.enum(["pendente", "ok", "erro"]).optional().describe("Regras de comentário: como saiu a resposta pública"),
          }),
        ),
        total: z.number().int(),
        tem_mais: z.boolean(),
        proximo: z.number().int().describe("Passe em `depois_de` para ler os próximos"),
        aviso: z.string().optional(),
      }),
    },
    async (args, mcp, ctx) => {
      const web = ctx.webhook ? await ctx.webhook.resolver() : ({ estado: "nao_configurado" } as const);
      if (web.estado !== "ok") {
        return respostaJson({ configurado: false, disparos: [], total: 0, tem_mais: false, proximo: args.depois_de, aviso: fraseDeConfiguracaoDoWebhook(web, ehExtensao()) });
      }
      await ctx.contas.esperar();
      const filtro = args.conta !== undefined && args.conta.trim() !== "" ? await resolverConta(ctx.contas, args.conta) : undefined;
      // Com várias contas, o filtro precisa de um Worker que o entenda: um de antes devolveria tudo sem avisar.
      if (filtro && ctx.contas.contas.length > 1 && (await lerEstadoDoWorker(web, opcoes(ctx, mcp.mcpReq.signal))).multicontas !== true) throw new Error(FRASE_WORKER_ANTIGO);
      const consulta = new URLSearchParams({ after: String(args.depois_de), limite: String(args.limite), ...(filtro && ctx.contas.contas.length > 1 ? { conta: filtro.id } : {}) });
      const r = await chamarAdmin<{ disparos: DisparoDoWorker[]; cursor: number; tem_mais: boolean }>(
        web,
        { metodo: "GET", caminho: `/disparos?${consulta}` },
        opcoes(ctx, mcp.mcpReq.signal),
      );
      const varias = ctx.contas.contas.length > 1;
      const disparos = r.disparos.map((d) => ({
        id: d.id,
        regra_id: d.regra_id,
        regra: d.regra_nome,
        ...(d.conta && varias ? { conta: contasEmTexto(ctx, [d.conta]) } : {}),
        quem: d.pessoa,
        quando: d.quando,
        resultado: d.resultado,
        frase: fraseDoDisparo(d),
        ...(d.codigo && d.resultado !== "pulado" ? { codigo: d.codigo } : {}),
        ...(d.resultado === "pulado" ? { motivo: motivoDoPulo(d.codigo) } : {}),
        ...(d.usuario ? { usuario: d.usuario } : {}),
        ...(d.comentario_id ? { comentario_id: d.comentario_id } : {}),
        ...(d.privado ? { privado: d.privado } : {}),
        ...(d.publico ? { publico: d.publico } : {}),
      }));
      const avisos = [...(disparos.length === 0 ? ["Nenhum disparo novo."] : []), ...[await avisoDaVersaoDoWorker(web, opcoes(ctx, mcp.mcpReq.signal))].filter((a): a is string => a !== null)];
      return respostaJson({
        configurado: true,
        disparos,
        total: disparos.length,
        tem_mais: r.tem_mais,
        proximo: r.cursor,
        ...(avisos.length > 0 ? { aviso: avisos.join(" ") } : {}),
      });
    },
  );

  // ================== criar ==================
  registrarEscrita(
    server,
    "ig_criar_regra",
    { destrutiva: false, idempotente: false },
    {
      title: "Criar uma regra de resposta automática",
      description:
        "Cria uma regra que o Worker do webhook com fila executa sozinho, 24 h por dia, mesmo com o Mac desligado. `contas`: para quais contas a regra vale (o @, o ID ou o nome do cliente; um cliente com várias contas vale por todas elas); a regra só dispara para eventos dessas contas. Com mais de uma conta conectada, `contas` é obrigatório; com uma só, é ela. Cada conta aceita até 50 regras. " +
        "`gatilho`: `{tipo: \"postback\", payload}` (toque em ice breaker ou item de menu), `{tipo: \"quick_reply\", payload}` (toque em resposta rápida) `{tipo: \"palavra_chave_dm\", palavras: [...], modo?: \"contem\" | \"igual\"}` (a palavra inteira na DM, sem acento e sem maiúsculas; `contem` é o padrão) ou `{tipo: \"palavra_comentario\", palavras: [...], modo?, qualquer?, posts?}` (comentário num post ou reel: as palavras, ou `qualquer: true` para qualquer comentário; `posts` é \"todos\" (padrão) ou a lista de ids dos posts e reels). " +
        "`acao`: `{texto, botoes?}` (botões com link, até 3), `{cartao}`, `{texto, respostas_rapidas}` ou `{so_marcar: true}` (não responde; só marca o evento para você olhar). O texto vai exatamente como escrito, sem {nome}. Os mesmos limites de ig_responder_dm. Com o gatilho de comentário a ação é outra: `{privado?, publico?}`, com ao menos uma. `privado` é a DM que vai no privado a quem comentou (`{texto, botoes?}`, `{cartao}` ou `{texto, respostas_rapidas}`, como acima) e `publico` é uma lista de 1 a 5 textos de resposta pública, dos quais o Worker sorteia um a cada vez (`{usuario}` vira o @ de quem comentou, uma vez por texto). " +
        "`travas` (opcional): `uma_vez_por_pessoa` (padrão desligada: responde toda vez; ligada, responde uma vez só a cada pessoa), `por_hora` (padrão 30, até 200), `ate` (validade com fuso) e `so_para` (lista de IGSIDs: modo teste, só eles recebem). O Worker ainda limita 100 respostas por hora POR CONTA, só responde a quem escreveu nas últimas 24 h e nunca à própria conta. `ligada` (padrão true). " +
        "No comentário valem as regras da Meta, sempre: uma resposta no privado por comentário, até 7 dias depois dele, 750 por hora por conta; comentário que é resposta a outro comentário e comentário da própria conta nunca disparam, e um comentário dispara no máximo uma regra (a primeira). O app da Meta precisa assinar o campo `comments` do webhook (além de `messages`). Pede o sim do dono da conta no formulário do app, onde ele vê as contas, o gatilho, a mensagem exata, os botões com o endereço inteiro e as travas, e SÓ cria depois dele. Só existe na aba Code: na conversa comum não aparece e responde \"Bloqueado\". Precisa do segredo de administração do webhook e, com várias contas, dos tokens já enviados ao Worker (ig_enviar_token_ao_webhook). " +
        'Exemplos: "quando alguém mandar \'preço\' na DM do @loja, responde com o link da loja"; "quem comentar EU QUERO no reel recebe o link no privado e uma resposta pública" (gatilho palavra_comentario com palavras [\"eu quero\"], posts [id do reel], acao {privado: {texto, botoes: [{titulo, url}]}, publico: [\"Te mandei no privado, {usuario}!\"]}).',
      inputSchema: z.strictObject({
        nome: z.string().describe("Nome da regra, para você reconhecer (até 80 caracteres)"),
        contas: z.array(z.string().max(100)).max(50).optional().describe(DESCRICAO_DAS_CONTAS),
        gatilho: GatilhoSchema.describe("Quando a regra dispara"),
        acao: AcaoSchema.describe("O que a regra faz"),
        travas: TravasSchema.optional().describe("Opcional: limites da regra"),
        ligada: z.boolean().optional().describe("Padrão true: a regra já nasce ligada"),
      }),
    },
    async (args, _mcp, escrever, ctx) => {
      const { contas: contasPedidas, ...resto } = args;
      const dados = conferirRegra(resto);
      const contas = await resolverContasDaRegra(ctx, contasPedidas);
      const web = await webhookParaRegras(ctx, true);
      const ids = await contasParaOWorker(ctx, web, contas, opcoes(ctx));
      const quais = rotulosDeContas(ctx, contas);
      const corpo = { ...dados, ...(ids ? { contas: ids } : {}) };
      const previa = (): Previa => ({
        titulo: `Criar a regra "${dados.nome}" em nome de ${quais}`,
        conta: quais,
        alvo: "regra de resposta automática",
        registro: `criou a regra de resposta automática "${dados.nome}" (${dados.gatilho.tipo}) para ${quais}`,
        botao: "Criar",
        formulario: {
          blocos: [[`Criar a regra "${dados.nome}" para ${quais}${dados.ligada ? "" : " (nasce DESLIGADA)"}.`], ...blocosDaRegra(dados)],
          avisos: dados.ligada ? [soMarca(dados.acao) ? "A regra marca o evento sozinha, a qualquer hora, mesmo com o seu computador desligado." : "A regra responde sozinha, a qualquer hora, mesmo com o seu computador desligado."] : [],
          campo: "Criar regra",
        },
      });
      return escrever("ig_criar_regra", corpo, previa, async (c) => {
        const w = await webhookParaRegras(ctx, true);
        const r = await chamarAdmin<{ regra: RegraDoWorker }>(w, { metodo: "POST", caminho: "/regras", corpo: c }, opcoes(ctx));
        return { regra_id: r.regra.id, nome: r.regra.nome, ligada: r.regra.ligada, ...(r.regra.contas ? { contas: contasEmTexto(ctx, r.regra.contas) } : {}) };
      });
    },
  );

  // ================== editar ==================
  registrarEscrita(
    server,
    "ig_editar_regra",
    { destrutiva: false, idempotente: true },
    {
      title: "Editar uma regra de resposta automática",
      description:
        "Muda uma regra que já existe (veja os ids com ig_listar_regras). Mande só o que muda: `nome`, `ligada` (liga ou desliga a regra), `contas` (troca a lista de contas inteira: o @, o ID ou o nome do cliente), `gatilho` ou `acao` (cada um troca o anterior inteiro) e `travas` (só os campos que vierem; `ate: null` e `so_para: null` tiram). Os mesmos formatos e limites de ig_criar_regra. " +
        'Pede o sim do dono da conta no formulário do app, onde ele vê como a regra fica, e SÓ muda depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado". Precisa do segredo de administração do webhook. ' +
        'Exemplo: "desliga a regra do preço", "muda o texto da regra de boas-vindas", "põe a regra também no @filial".',
      inputSchema: z.strictObject({
        regra_id: RegraIdSchema,
        nome: z.string().optional().describe("Novo nome"),
        ligada: z.boolean().optional().describe("true liga, false desliga a regra"),
        contas: z.array(z.string().max(100)).min(1).max(50).optional().describe("Novas contas da regra (troca a lista inteira): o @, o ID ou o nome do cliente"),
        gatilho: GatilhoSchema.optional().describe("Novo gatilho (troca o anterior inteiro)"),
        acao: AcaoSchema.optional().describe("Nova ação (troca a anterior inteira)"),
        travas: TravasSchema.optional().describe("Travas a mudar (só os campos que vierem)"),
      }),
    },
    async ({ regra_id, contas: contasPedidas, ...mudancasBrutas }, mcp, escrever, ctx) => {
      const web = await webhookParaRegras(ctx, true);
      const atual = achar((await lerRegras(ctx, web, mcp.mcpReq.signal)).regras, regra_id);
      const semOutros = Object.values(mudancasBrutas).every((v) => v === undefined);
      let mudancas: MudancasDaRegra;
      let depois: DadosDaRegra = atual;
      if (semOutros && contasPedidas !== undefined) mudancas = {};
      else ({ mudancas, depois } = conferirEdicao(atual, mudancasBrutas));
      let ids: string[] | undefined;
      if (contasPedidas !== undefined) {
        const contas = await resolverContasDaRegra(ctx, contasPedidas);
        ids = await contasParaOWorker(ctx, web, contas, opcoes(ctx, mcp.mcpReq.signal));
        if (ids) mudancas = { ...mudancas, contas: ids };
        else if (semOutros) throw new Error("Esse Worker ainda não separa as regras por conta (ele guarda um token só): não há o que mudar em `contas`. Nada foi alterado.");
      }
      const campos = (["nome", "ligada", "contas", "gatilho", "acao", "travas"] as const).filter((k) => mudancas[k] !== undefined);
      const corpo = { regra_id, mudancas };
      await ctx.contas.esperar();
      const dela = atual.contas ? rotulosEmTexto(ctx, ids ?? atual.contas) : rotulosDeContas(ctx, ctx.contas.contas);
      const rotulo = (c: string): string => (c === "ligada" ? "ligar ou desligar" : c === "acao" ? "mensagem" : c);
      const previa = (): Previa => ({
        titulo: `Editar a regra "${atual.nome}" em nome de ${dela}`,
        conta: dela,
        alvo: "regra de resposta automática",
        registro: `editou a regra de resposta automática "${atual.nome}" (${campos.join(", ")})`,
        botao: "Editar",
        formulario: {
          blocos: [
            [`Mudar a regra "${atual.nome}" de ${dela} (muda: ${campos.map(rotulo).join(", ")}). Fica assim, ${depois.ligada ? "LIGADA" : "DESLIGADA"}:`],
            [`Nome: ${depois.nome}`, ...(ids ? [`Contas: ${rotulosEmTexto(ctx, ids)}`] : [])],
            ...blocosDaRegra(depois),
          ],
          avisos: ["A mudança vale já para as próximas mensagens."],
          campo: "Editar regra",
        },
      });
      return escrever("ig_editar_regra", corpo, previa, async (c) => {
        const w = await webhookParaRegras(ctx, true);
        const r = await chamarAdmin<{ regra: RegraDoWorker }>(w, { metodo: "PUT", caminho: `/regras/${c.regra_id}`, corpo: c.mudancas }, opcoes(ctx));
        return { regra_id: r.regra.id, nome: r.regra.nome, ligada: r.regra.ligada, ...(r.regra.contas ? { contas: contasEmTexto(ctx, r.regra.contas) } : {}) };
      });
    },
  );

  // ================== apagar ==================
  registrarEscrita(
    server,
    "ig_apagar_regra",
    { destrutiva: true, idempotente: true },
    {
      title: "Apagar uma regra de resposta automática",
      description:
        "Apaga uma regra de resposta automática (veja os ids com ig_listar_regras). Não tem volta: para só parar de usar, prefira ig_editar_regra com `ligada: false`. Se a regra vale para mais de uma conta, some de todas. O histórico de disparos dela continua. " +
        'Pede o sim do dono da conta no formulário do app (a caixa começa desmarcada) e SÓ apaga depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado". Precisa do segredo de administração do webhook.',
      inputSchema: z.strictObject({ regra_id: RegraIdSchema }),
    },
    async ({ regra_id }, mcp, escrever, ctx) => {
      const web = await webhookParaRegras(ctx, true);
      const atual = achar((await lerRegras(ctx, web, mcp.mcpReq.signal)).regras, regra_id);
      await ctx.contas.esperar();
      const dela = atual.contas ? rotulosEmTexto(ctx, atual.contas) : rotulosDeContas(ctx, ctx.contas.contas);
      const previa = (): Previa => ({
        titulo: `Apagar a regra "${atual.nome}" em nome de ${dela}`,
        conta: dela,
        alvo: "regra de resposta automática",
        registro: `apagou a regra de resposta automática "${atual.nome}"`,
        detalhes: ["Ação sem volta: a regra some."],
        botao: "Apagar",
        irreversivel: true,
        formulario: {
          blocos: [[`Apagar a regra "${atual.nome}" de ${dela}.`, `Ela ${verboDaRegra(atual.acao)} quando ${fraseDoGatilho(atual.gatilho)}.`, `Já disparou ${atual.disparos} ${atual.disparos === 1 ? "vez" : "vezes"}.`, "Apagar não tem volta."]],
          campo: "Apagar regra",
        },
      });
      return escrever("ig_apagar_regra", { regra_id }, previa, async (c) => {
        const w = await webhookParaRegras(ctx, true);
        await chamarAdmin(w, { metodo: "DELETE", caminho: `/regras/${c.regra_id}` }, opcoes(ctx));
        return { apagada: true, regra_id: c.regra_id };
      });
    },
  );

  // ================== pausar ==================
  registrarEscrita(
    server,
    "ig_pausar_regras",
    { destrutiva: false, idempotente: true },
    {
      title: "Pausar ou religar as respostas automáticas",
      description:
        "O \"para tudo\" das respostas automáticas: `pausar: true` PARA as regras na hora, sem formulário (nenhuma dispara até religar). Sem `conta`, pausa TODAS as contas; com `conta` (o @, o ID ou o nome do cliente), só ela. Use no mesmo instante em que o dono disser \"para o robô\", \"chega\" ou \"desliga as respostas\". " +
        "`pausar: false` religa (sem `conta`, todas; com `conta`, só ela), e isso SIM pede o sim do dono da conta no formulário do app (só existe na aba Code; sem formulário responde \"Bloqueado\"). Pausar não apaga nem desliga nenhuma regra. Precisa do segredo de administração do webhook.",
      inputSchema: z.strictObject({
        pausar: z.boolean().describe("true: para agora. false: religa (pede o formulário)"),
        conta: z.string().max(100).optional().describe("Opcional: o @, o ID ou o nome do cliente de uma conta. Sem ela, vale para todas as contas"),
      }),
    },
    async ({ pausar, conta }, mcp, escrever, ctx) => {
      await ctx.contas.esperar();
      const varias = ctx.contas.contas.length > 1;
      const alvo = conta !== undefined && conta.trim() !== "" ? await resolverContasDaRegra(ctx, [conta]) : undefined;
      // Uma conta só conectada: pausar "a conta" é pausar tudo (o Worker de antes das várias contas também entende).
      const porConta = alvo !== undefined && varias ? alvo : undefined;
      const dela = porConta ? rotulosDeContas(ctx, porConta) : "todas as contas";
      if (pausar) {
        const web = await webhookParaRegras(ctx, true);
        if (porConta) await contasParaOWorker(ctx, web, porConta, opcoes(ctx, mcp.mcpReq.signal));
        const r = await executarEscritaDireta(ctx, { ferramenta: "ig_pausar_regras", alvo: porConta ? `respostas automáticas de ${dela}` : "respostas automáticas", desfazer: "ig_pausar_regras com pausar false (pede o formulário)", detalhes: { pausar: true, ...(porConta ? { contas: porConta.map((c) => c.id) } : {}) } }, async () => {
          if (!porConta) return chamarAdmin<{ pausado: boolean }>(web, { metodo: "POST", caminho: "/pausa", corpo: { pausado: true } }, opcoes(ctx, mcp.mcpReq.signal));
          let ultimo: { pausado: boolean } = { pausado: false };
          for (const c of porConta) ultimo = await chamarAdmin<{ pausado: boolean }>(web, { metodo: "POST", caminho: "/pausa", corpo: { pausado: true, conta: c.id } }, opcoes(ctx, mcp.mcpReq.signal));
          return ultimo;
        });
        return respostaJson({
          pausado: porConta ? false : r.pausado,
          ...(porConta ? { contas_pausadas: porConta.map(arrobaOuId) } : {}),
          aviso: porConta
            ? `As respostas automáticas de ${dela} estão PAUSADAS: nenhuma regra delas dispara até religar (ig_pausar_regras com pausar false e a conta, pelo formulário). As outras contas seguem. Nenhuma regra foi apagada.`
            : "As respostas automáticas estão PAUSADAS: nenhuma regra dispara até religar (ig_pausar_regras com pausar false, pelo formulário). Nenhuma regra foi apagada.",
        });
      }
      if (!clienteTemFormulario(server, mcp)) throw new Error(mensagemSemFormulario("ig_pausar_regras", ctx.config.contaId));
      const web = await webhookParaRegras(ctx, true);
      if (porConta) await contasParaOWorker(ctx, web, porConta, opcoes(ctx, mcp.mcpReq.signal));
      const { regras } = await lerRegras(ctx, web, mcp.mcpReq.signal);
      const doEscopo = porConta ? regras.filter((r) => r.contas === undefined || r.contas.some((id) => porConta.some((c) => c.id === id))) : regras;
      const ligadas = doEscopo.filter((r) => r.ligada).length;
      const quais = porConta ? dela : rotulosDeContas(ctx, ctx.contas.contas);
      const previa = (): Previa => ({
        titulo: porConta ? `Religar as respostas automáticas de ${dela}` : `Religar as respostas automáticas${varias ? " de todas as contas" : ` de ${quais}`}`,
        conta: quais,
        alvo: "respostas automáticas",
        registro: porConta ? `religou as respostas automáticas de ${dela}` : "religou as respostas automáticas",
        botao: "Religar",
        formulario: {
          blocos: [[porConta ? `Religar as respostas automáticas de ${dela}.` : varias ? `Religar as respostas automáticas de todas as contas (${quais}).` : `Religar as respostas automáticas de ${quais}.`, ligadas === 0 ? "Nenhuma regra está ligada hoje." : `${ligadas} ${ligadas === 1 ? "regra volta" : "regras voltam"} a responder sozinha${ligadas === 1 ? "" : "s"}.`]],
          avisos: ["Respondem a qualquer hora, mesmo com o seu computador desligado."],
          campo: "Religar respostas",
        },
      });
      return escrever("ig_pausar_regras", { pausar: false, ...(porConta ? { contas: porConta.map((c) => c.id) } : {}) }, previa, async (c) => {
        const w = await webhookParaRegras(ctx, true);
        const so = (c as { contas?: string[] }).contas;
        if (!so) {
          const r = await chamarAdmin<{ pausado: boolean }>(w, { metodo: "POST", caminho: "/pausa", corpo: { pausado: false } }, opcoes(ctx));
          return { pausado: r.pausado };
        }
        let ultimo: { pausado: boolean } = { pausado: false };
        for (const id of so) ultimo = await chamarAdmin<{ pausado: boolean }>(w, { metodo: "POST", caminho: "/pausa", corpo: { pausado: false, conta: id } }, opcoes(ctx));
        return { pausado: ultimo.pausado, contas_religadas: contasEmTexto(ctx, so) };
      });
    },
  );

  // ================== os tokens no Worker ==================
  registrarEscrita(
    server,
    "ig_enviar_token_ao_webhook",
    { destrutiva: false, idempotente: true },
    {
      title: "Enviar os tokens do Instagram ao webhook",
      description:
        "Manda ao Worker do webhook com fila TODOS os tokens do Instagram (os que estão no cofre do computador, nunca pela conversa), de uma vez, com as contas de cada um. O Worker os guarda cifrados e passa a responder cada conta com o token dela, com o Mac desligado. Substitui os tokens que o Worker já tinha (e, se havia regras de antes das várias contas, elas passam para a primeira conta). Faça na primeira vez e sempre que um token ou uma conta mudar; quando a página de contas adiciona ou remove um token, o conector já reenvia sozinho se o Worker estiver ligado. " +
        'Pede o sim do dono da conta no formulário do app e SÓ envia depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado". Precisa do segredo de administração do webhook. Os tokens nunca são mostrados nem devolvidos.',
      inputSchema: z.strictObject({}),
    },
    async (_args, mcp, escrever, ctx) => {
      const web = await webhookParaRegras(ctx, true);
      const { tokens } = await coletarTokensParaOWorker(ctx);
      if (tokens.length === 0) {
        const falhas = ctx.contas.falhas();
        throw new Error(falhas.length > 0 ? `Nenhum token funcionou agora, então não há o que enviar ao webhook. ${falhas.join("; ")}. Nada foi alterado.` : (ctx.contas.erroDeLeitura ?? mensagemSemToken()));
      }
      const estado: EstadoDoWorker = await lerEstadoDoWorker(web, opcoes(ctx, mcp.mcpReq.signal));
      if (estado.multicontas !== true) throw new Error(`${FRASE_WORKER_ANTIGO} Nada foi alterado.`);
      const contas = tokens.flatMap((t) => t.contas.map((c) => ({ id: c.id, conta: { arroba: c.arroba } })));
      const quais = listaDeContas(contas);
      const migram = estado.contas === undefined || estado.contas.length === 0;
      const previa = (): Previa => ({
        titulo: contas.length === 1 ? `Enviar o token do Instagram de ${quais} ao webhook` : `Enviar os tokens de ${contas.length} contas ao webhook`,
        conta: quais,
        alvo: "webhook com fila",
        registro: `enviou ${tokens.length === 1 ? "o token" : `os ${tokens.length} tokens`} do Instagram ao webhook com fila (cifrado no Worker)`,
        botao: "Enviar tokens",
        formulario: {
          blocos: [
            contas.length === 1
              ? [`Enviar o token do Instagram de ${quais} ao webhook com fila.`, "O Worker guarda uma cópia cifrada para responder com o seu computador desligado. O token não aparece aqui nem na conversa."]
              : [`Enviar ao webhook com fila ${tokens.length === 1 ? "o token" : `os ${tokens.length} tokens`} das ${contas.length} contas: ${quais}.`, "O Worker guarda uma cópia cifrada de cada um e responde cada conta com o token dela, com o seu computador desligado. Substitui os tokens que ele já tinha. Os tokens não aparecem aqui nem na conversa."],
            ...(migram ? [["As regras de antes das várias contas, se houver, passam a valer só para a primeira conta."]] : []),
          ],
          avisos: [AVISO_DO_TOKEN],
          campo: "Enviar tokens",
        },
      });
      return escrever("ig_enviar_token_ao_webhook", {}, previa, async () => {
        const r = await enviarTokenAoWebhook(ctx, opcoes(ctx));
        return { enviado: true, origem: "contas", tokens: r.tokens, contas: r.contas, regras_migradas: r.regras_migradas, gravado_em: r.gravado_em };
      });
    },
  );
}
