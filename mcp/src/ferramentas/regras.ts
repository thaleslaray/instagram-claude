// 0.12.0: as regras de resposta automática do webhook com fila (Worker da pasta `webhook-fila/`), que respondem 24 h com o Mac
// desligado. Sete ferramentas, todas falando com as rotas de administração do Worker (Bearer + assinatura HMAC):
// - leitura livre: ig_listar_regras, ig_disparos_das_regras;
// - escrita SEMPRE pelo formulário do app (como a configuração da 0.10.0; só existem onde o app abre formulário): ig_criar_regra,
//   ig_editar_regra, ig_apagar_regra e ig_enviar_token_ao_webhook (a primeira vez que o Worker recebe o token do Instagram);
// - ig_pausar_regras: PARAR age na hora, sem formulário ("para o robô" tem de funcionar em qualquer app); religar exige o formulário.
// O formulário é enxuto (0.8.2): o gatilho, a mensagem exata, os botões com a URL inteira e as travas; nenhum número interno.
// Texto de DM nunca passa por aqui: o histórico do Worker guarda quem, quando e o resultado, não o que a pessoa escreveu.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Previa } from "../confirmacao.ts";
import { CONTA_TOKEN, mensagemSemToken } from "../cofre.ts";
import { ehExtensao } from "../config.ts";
import { clienteTemFormulario, registrarEscrita, registrarLeitura, respostaJson } from "../respostas.ts";
import { fraseDeConfiguracaoDoWebhook } from "../webhook-fila.ts";
import { mensagemSemFormulario } from "../escrita.ts";
import { executarEscritaDireta } from "../escrita-direta.ts";
import type { Contexto } from "../contexto.ts";
import {
  AcaoSchema,
  blocosDaRegra,
  chamarAdmin,
  conferirEdicao,
  conferirRegra,
  enviarTokenAoWebhook,
  fraseDoGatilho,
  GatilhoSchema,
  RegraIdSchema,
  TravasSchema,
  webhookParaRegras,
  type RegraDoWorker,
  type WebhookPronto,
} from "../regras.ts";
import { nomeDaConta } from "./comum.ts";

const RegraSchema = z.object({
  id: z.string(),
  nome: z.string(),
  ligada: z.boolean(),
  gatilho: z.looseObject({ tipo: z.string() }),
  acao: z.looseObject({}),
  travas: z.looseObject({}),
  criada_em: z.string(),
  disparos: z.number().int().describe("Quantas vezes a regra já disparou com sucesso (respostas enviadas e marcações)"),
});

const AVISO_DO_TOKEN = "O Worker guarda uma cópia cifrada do token do Instagram para responder com o Mac desligado: ative a verificação em duas etapas (2FA) na conta da Cloudflare, porque quem entra nela e conhece o ADMIN_SECRET manda DM por esta conta.";

export function registrarRegras(server: McpServer, _base: Contexto): void {
  const conta = (ctx: Contexto) => nomeDaConta(ctx);
  const opcoes = (ctx: Contexto, signal?: AbortSignal) => ({ ...(ctx.webhook?.fetch ? { fetch: ctx.webhook.fetch } : {}), ...(signal ? { signal } : {}) });
  const lerRegras = async (ctx: Contexto, web: WebhookPronto, signal?: AbortSignal) => chamarAdmin<{ pausado: boolean; regras: RegraDoWorker[] }>(web, { metodo: "GET", caminho: "/regras" }, opcoes(ctx, signal));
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
        "Lista as regras de resposta automática que o Worker do webhook com fila executa (elas respondem DMs 24 h, com o Mac desligado): cada regra com `id`, `nome`, se está `ligada`, o `gatilho` (toque com payload exato, ou palavras na DM), a `acao` (o texto exato, botões, cartão, respostas rápidas, ou só marcar), as `travas` (uma vez por pessoa, por hora, validade, só para quem) e quantas vezes já disparou. " +
        "Traz também se as regras estão `pausado` e o estado do Worker (se tem o token do Instagram e de onde, o último problema). Leitura livre, sem formulário. " +
        "Só funciona com o webhook com fila ligado (endereço e token na configuração da extensão); sem ele a resposta diz como ligar. " +
        'Exemplos: "que respostas automáticas eu tenho?", "a regra do preço está funcionando?", "o robô está pausado?".',
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        configurado: z.boolean(),
        pausado: z.boolean().optional(),
        regras: z.array(RegraSchema),
        total: z.number().int(),
        administracao_configurada: z.boolean().optional().describe("false: falta o segredo de administração; dá para ler as regras, mas não criar, mudar nem pausar"),
        worker: z
          .object({
            token_do_instagram: z.object({ presente: z.boolean(), origem: z.string().nullable(), gravado_em: z.string().nullable() }).describe("Se o Worker tem o token do Instagram para responder, e de onde vem (segredo do Worker ou renovado pelo conector). Nunca o valor"),
            limite_global_por_hora: z.number().int(),
            usados_na_ultima_hora: z.number().int(),
            ultimo_problema: z.object({ quando: z.string(), motivo: z.string() }).nullable(),
          })
          .optional(),
        aviso: z.string().optional(),
      }),
    },
    async (_args, mcp, ctx) => {
      const web = ctx.webhook ? await ctx.webhook.resolver() : ({ estado: "nao_configurado" } as const);
      if (web.estado !== "ok") {
        return respostaJson({ configurado: false, regras: [], total: 0, aviso: fraseDeConfiguracaoDoWebhook(web, ehExtensao()) });
      }
      const [lista, estado] = await Promise.all([
        lerRegras(ctx, web, mcp.mcpReq.signal),
        chamarAdmin<{ token: { presente: boolean; origem: string | null; gravado_em: string | null }; limite_global_por_hora: number; usados_na_ultima_hora: number; ultimo_problema: { quando: string; motivo: string } | null }>(web, { metodo: "GET", caminho: "/estado" }, opcoes(ctx, mcp.mcpReq.signal)),
      ]);
      const avisos: string[] = [];
      if (web.admin === undefined) avisos.push(web.adminProblema ?? "Falta o segredo de administração do webhook (IG_WEBHOOK_ADMIN_SECRET): dá para ler, mas não criar, mudar, apagar nem pausar regras.");
      if (lista.pausado) avisos.push("As regras estão PAUSADAS: nenhuma responde até religar (ig_pausar_regras com pausar false, pelo formulário).");
      if (!estado.token.presente) avisos.push("O Worker não tem o token do Instagram: nenhuma regra consegue responder (só marcar). Use ig_enviar_token_ao_webhook ou ponha o segredo IG_TOKEN no Worker.");
      if (lista.regras.length === 0) avisos.push("Nenhuma regra criada ainda.");
      return respostaJson({
        configurado: true,
        pausado: lista.pausado,
        regras: lista.regras,
        total: lista.regras.length,
        administracao_configurada: web.admin !== undefined,
        worker: { token_do_instagram: estado.token, limite_global_por_hora: estado.limite_global_por_hora, usados_na_ultima_hora: estado.usados_na_ultima_hora, ultimo_problema: estado.ultimo_problema },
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
        "Lê o histórico do que as regras de resposta automática fizeram: para cada disparo, a regra, `quem` (o IGSID), `quando` (ISO UTC) e o `resultado` (`ok` enviou, `erro` com o `codigo` da Meta ou `sem_token`, `marcado` quando a regra só marcou). Nunca traz o texto da DM de quem escreveu. " +
        "`depois_de` é o id do último disparo já visto (padrão 0, do começo); `limite` vai de 1 a 100 (padrão 50); se `tem_mais` vier true, chame de novo com `proximo`. O histórico fica 30 dias. Leitura livre, sem formulário. " +
        'Exemplos: "a regra do preço respondeu hoje?", "deu algum erro nas respostas automáticas?".',
      inputSchema: z.strictObject({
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
            quem: z.string().describe("O IGSID de quem recebeu"),
            quando: z.string(),
            resultado: z.enum(["pendente", "ok", "erro", "marcado"]),
            codigo: z.string().optional().describe("Em `erro`: o código da Meta (551, 100/2534014...), `rede`, `tempo` ou `sem_token`"),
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
      const r = await chamarAdmin<{ disparos: Array<{ id: number; regra_id: string; regra_nome: string; pessoa: string; quando: string; resultado: "pendente" | "ok" | "erro" | "marcado"; codigo: string | null }>; cursor: number; tem_mais: boolean }>(
        web,
        { metodo: "GET", caminho: `/disparos?${new URLSearchParams({ after: String(args.depois_de), limite: String(args.limite) })}` },
        opcoes(ctx, mcp.mcpReq.signal),
      );
      const disparos = r.disparos.map((d) => ({ id: d.id, regra_id: d.regra_id, regra: d.regra_nome, quem: d.pessoa, quando: d.quando, resultado: d.resultado, ...(d.codigo ? { codigo: d.codigo } : {}) }));
      return respostaJson({
        configurado: true,
        disparos,
        total: disparos.length,
        tem_mais: r.tem_mais,
        proximo: r.cursor,
        ...(disparos.length === 0 ? { aviso: "Nenhum disparo novo." } : {}),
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
        "Cria uma regra que o Worker do webhook com fila executa sozinho, 24 h por dia, mesmo com o Mac desligado. `gatilho`: `{tipo: \"postback\", payload}` (toque em ice breaker ou item de menu), `{tipo: \"quick_reply\", payload}` (toque em resposta rápida) ou `{tipo: \"palavra_chave_dm\", palavras: [...], modo?: \"contem\" | \"igual\"}` (a palavra inteira na DM, sem acento e sem maiúsculas; `contem` é o padrão). " +
        "`acao`: `{texto, botoes?}` (botões com link, até 3), `{cartao}`, `{texto, respostas_rapidas}` ou `{so_marcar: true}` (não responde; só marca o evento para você olhar). O texto vai exatamente como escrito, sem {nome}. Os mesmos limites de ig_responder_dm. " +
        "`travas` (opcional): `uma_vez_por_pessoa` (padrão true), `por_hora` (padrão 30, até 200), `ate` (validade com fuso) e `so_para` (lista de IGSIDs: modo teste, só eles recebem). O Worker ainda limita 100 por hora no total, só responde a quem escreveu nas últimas 24 h e nunca à própria conta. `ligada` (padrão true). " +
        "Comentário não é gatilho nesta versão. Pede o sim do dono da conta no formulário do app, onde ele vê o gatilho, a mensagem exata, os botões com o endereço inteiro e as travas, e SÓ cria depois dele. Só existe na aba Code: na conversa comum não aparece e responde \"Bloqueado\". Precisa do segredo de administração do webhook. " +
        'Exemplo: "quando alguém mandar \'preço\' na DM, responde com o link da loja".',
      inputSchema: z.strictObject({
        nome: z.string().describe("Nome da regra, para você reconhecer (até 80 caracteres)"),
        gatilho: GatilhoSchema.describe("Quando a regra dispara"),
        acao: AcaoSchema.describe("O que a regra faz"),
        travas: TravasSchema.optional().describe("Opcional: limites da regra"),
        ligada: z.boolean().optional().describe("Padrão true: a regra já nasce ligada"),
      }),
    },
    async (args, _mcp, escrever, ctx) => {
      const dados = conferirRegra(args);
      await webhookParaRegras(ctx, true);
      const previa = (): Previa => ({
        titulo: `Criar a regra "${dados.nome}" em nome de ${conta(ctx)}`,
        conta: conta(ctx),
        alvo: "regra de resposta automática",
        registro: `criou a regra de resposta automática "${dados.nome}" (${dados.gatilho.tipo})`,
        botao: "Criar",
        formulario: {
          blocos: [[`Criar a regra "${dados.nome}" para ${conta(ctx)}${dados.ligada ? "" : " (nasce DESLIGADA)"}.`], ...blocosDaRegra(dados)],
          avisos: dados.ligada ? ["A regra responde sozinha, a qualquer hora, mesmo com o seu computador desligado."] : [],
          campo: "Criar regra",
        },
      });
      return escrever("ig_criar_regra", dados, previa, async (c) => {
        const web = await webhookParaRegras(ctx, true);
        const r = await chamarAdmin<{ regra: RegraDoWorker }>(web, { metodo: "POST", caminho: "/regras", corpo: c }, opcoes(ctx));
        return { regra_id: r.regra.id, nome: r.regra.nome, ligada: r.regra.ligada };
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
        "Muda uma regra que já existe (veja os ids com ig_listar_regras). Mande só o que muda: `nome`, `ligada` (liga ou desliga a regra), `gatilho` ou `acao` (cada um troca o anterior inteiro) e `travas` (só os campos que vierem; `ate: null` e `so_para: null` tiram). Os mesmos formatos e limites de ig_criar_regra. " +
        'Pede o sim do dono da conta no formulário do app, onde ele vê como a regra fica, e SÓ muda depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado". Precisa do segredo de administração do webhook. ' +
        'Exemplo: "desliga a regra do preço", "muda o texto da regra de boas-vindas".',
      inputSchema: z.strictObject({
        regra_id: RegraIdSchema,
        nome: z.string().optional().describe("Novo nome"),
        ligada: z.boolean().optional().describe("true liga, false desliga a regra"),
        gatilho: GatilhoSchema.optional().describe("Novo gatilho (troca o anterior inteiro)"),
        acao: AcaoSchema.optional().describe("Nova ação (troca a anterior inteira)"),
        travas: TravasSchema.optional().describe("Travas a mudar (só os campos que vierem)"),
      }),
    },
    async ({ regra_id, ...mudancasBrutas }, mcp, escrever, ctx) => {
      const web = await webhookParaRegras(ctx, true);
      const atual = achar((await lerRegras(ctx, web, mcp.mcpReq.signal)).regras, regra_id);
      const { mudancas, depois } = conferirEdicao(atual, mudancasBrutas);
      const campos = (["nome", "ligada", "gatilho", "acao", "travas"] as const).filter((k) => mudancas[k] !== undefined);
      const corpo = { regra_id, mudancas };
      const previa = (): Previa => ({
        titulo: `Editar a regra "${atual.nome}" em nome de ${conta(ctx)}`,
        conta: conta(ctx),
        alvo: "regra de resposta automática",
        registro: `editou a regra de resposta automática "${atual.nome}" (${campos.join(", ")})`,
        botao: "Editar",
        formulario: {
          blocos: [[`Mudar a regra "${atual.nome}" de ${conta(ctx)} (muda: ${campos.map((c) => (c === "ligada" ? "ligar ou desligar" : c === "acao" ? "mensagem" : c)).join(", ")}). Fica assim${depois.ligada ? "" : ", DESLIGADA"}:`], [`Nome: ${depois.nome}`], ...blocosDaRegra(depois)],
          avisos: ["A mudança vale já para as próximas mensagens."],
          campo: "Editar regra",
        },
      });
      return escrever("ig_editar_regra", corpo, previa, async (c) => {
        const w = await webhookParaRegras(ctx, true);
        const r = await chamarAdmin<{ regra: RegraDoWorker }>(w, { metodo: "PUT", caminho: `/regras/${c.regra_id}`, corpo: c.mudancas }, opcoes(ctx));
        return { regra_id: r.regra.id, nome: r.regra.nome, ligada: r.regra.ligada };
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
        "Apaga uma regra de resposta automática (veja os ids com ig_listar_regras). Não tem volta: para só parar de usar, prefira ig_editar_regra com `ligada: false`. O histórico de disparos dela continua. " +
        'Pede o sim do dono da conta no formulário do app (a caixa começa desmarcada) e SÓ apaga depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado". Precisa do segredo de administração do webhook.',
      inputSchema: z.strictObject({ regra_id: RegraIdSchema }),
    },
    async ({ regra_id }, mcp, escrever, ctx) => {
      const web = await webhookParaRegras(ctx, true);
      const atual = achar((await lerRegras(ctx, web, mcp.mcpReq.signal)).regras, regra_id);
      const previa = (): Previa => ({
        titulo: `Apagar a regra "${atual.nome}" em nome de ${conta(ctx)}`,
        conta: conta(ctx),
        alvo: "regra de resposta automática",
        registro: `apagou a regra de resposta automática "${atual.nome}"`,
        detalhes: ["Ação sem volta: a regra some."],
        botao: "Apagar",
        irreversivel: true,
        formulario: { blocos: [[`Apagar a regra "${atual.nome}" de ${conta(ctx)}.`, `Ela responde quando ${fraseDoGatilho(atual.gatilho)}.`, `Já disparou ${atual.disparos} ${atual.disparos === 1 ? "vez" : "vezes"}.`, "Apagar não tem volta."]], campo: "Apagar regra" },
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
        "O \"para tudo\" das respostas automáticas: `pausar: true` PARA todas as regras na hora, sem formulário (nenhuma dispara até religar). Use no mesmo instante em que o dono disser \"para o robô\", \"chega\" ou \"desliga as respostas\". " +
        "`pausar: false` religa, e isso SIM pede o sim do dono da conta no formulário do app (só existe na aba Code; sem formulário responde \"Bloqueado\"). Pausar não apaga nem desliga nenhuma regra. Precisa do segredo de administração do webhook.",
      inputSchema: z.strictObject({ pausar: z.boolean().describe("true: para todas as regras agora. false: religa (pede o formulário)") }),
    },
    async ({ pausar }, mcp, escrever, ctx) => {
      if (pausar) {
        const web = await webhookParaRegras(ctx, true);
        const r = await executarEscritaDireta(ctx, { ferramenta: "ig_pausar_regras", alvo: "respostas automáticas", desfazer: "ig_pausar_regras com pausar false (pede o formulário)", detalhes: { pausar: true } }, () =>
          chamarAdmin<{ pausado: boolean }>(web, { metodo: "POST", caminho: "/pausa", corpo: { pausado: true } }, opcoes(ctx, mcp.mcpReq.signal)),
        );
        return respostaJson({ pausado: r.pausado, aviso: "As respostas automáticas estão PAUSADAS: nenhuma regra dispara até religar (ig_pausar_regras com pausar false, pelo formulário). Nenhuma regra foi apagada." });
      }
      if (!clienteTemFormulario(server, mcp)) throw new Error(mensagemSemFormulario("ig_pausar_regras", ctx.config.contaId));
      const web = await webhookParaRegras(ctx, true);
      const { regras } = await lerRegras(ctx, web, mcp.mcpReq.signal);
      const ligadas = regras.filter((r) => r.ligada).length;
      const previa = (): Previa => ({
        titulo: `Religar as respostas automáticas de ${conta(ctx)}`,
        conta: conta(ctx),
        alvo: "respostas automáticas",
        registro: "religou as respostas automáticas",
        botao: "Religar",
        formulario: {
          blocos: [[`Religar as respostas automáticas de ${conta(ctx)}.`, ligadas === 0 ? "Nenhuma regra está ligada hoje." : `${ligadas} ${ligadas === 1 ? "regra volta" : "regras voltam"} a responder sozinha${ligadas === 1 ? "" : "s"}.`]],
          avisos: ["Respondem a qualquer hora, mesmo com o seu computador desligado."],
          campo: "Religar respostas",
        },
      });
      return escrever("ig_pausar_regras", { pausar: false }, previa, async () => {
        const w = await webhookParaRegras(ctx, true);
        const r = await chamarAdmin<{ pausado: boolean }>(w, { metodo: "POST", caminho: "/pausa", corpo: { pausado: false } }, opcoes(ctx));
        return { pausado: r.pausado };
      });
    },
  );

  // ================== o token no Worker ==================
  registrarEscrita(
    server,
    "ig_enviar_token_ao_webhook",
    { destrutiva: false, idempotente: true },
    {
      title: "Enviar o token do Instagram ao webhook",
      description:
        "Manda o token do Instagram (o que está no cofre do computador, nunca pela conversa) ao Worker do webhook com fila, que o guarda cifrado para as regras responderem com o Mac desligado. Faça na primeira vez e sempre que o token mudar; se o token já estiver no Worker como segredo `IG_TOKEN`, este envio o substitui. " +
        'Pede o sim do dono da conta no formulário do app e SÓ envia depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado". Precisa do segredo de administração do webhook. O token nunca é mostrado nem devolvido.',
      inputSchema: z.strictObject({}),
    },
    async (_args, _mcp, escrever, ctx) => {
      await webhookParaRegras(ctx, true);
      const temToken = await ctx.cofre.ler(CONTA_TOKEN);
      if (temToken === null || temToken === "") throw new Error(mensagemSemToken());
      const previa = (): Previa => ({
        titulo: `Enviar o token do Instagram de ${conta(ctx)} ao webhook`,
        conta: conta(ctx),
        alvo: "webhook com fila",
        registro: "enviou o token do Instagram ao webhook com fila (cifrado no Worker)",
        botao: "Enviar token",
        formulario: {
          blocos: [[`Enviar o token do Instagram de ${conta(ctx)} ao webhook com fila.`, "O Worker guarda uma cópia cifrada para responder com o seu computador desligado. O token não aparece aqui nem na conversa."]],
          avisos: [AVISO_DO_TOKEN],
          campo: "Enviar token",
        },
      });
      return escrever("ig_enviar_token_ao_webhook", {}, previa, async () => {
        const r = await enviarTokenAoWebhook(ctx, opcoes(ctx));
        return { enviado: true, origem: "renovado", gravado_em: r.gravado_em };
      });
    },
  );
}
