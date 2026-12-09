// 0.10.0: a configuração da conversa (Messaging API do login do Instagram). Dez ferramentas:
// - leitura livre: ig_ler_ice_breakers, ig_ler_menu, ig_listar_boas_vindas;
// - escrita, SEMPRE pelo formulário do app (como ig_responder_dm; só existem onde o app abre formulário): ig_definir_ice_breakers,
//   ig_apagar_ice_breakers, ig_definir_menu, ig_apagar_menu, ig_criar_boas_vindas, ig_editar_boas_vindas, ig_apagar_boas_vindas.
// O formulário é enxuto (0.8.2): o que muda, para a conta, e o aviso que pesa na decisão. O resultado vem na mesma chamada.
// O clique em cada pergunta, item ou resposta rápida chega só por webhook; desde a 0.11.0 se lê com ig_eventos_recebidos (webhook com fila).

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Previa } from "../confirmacao.ts";
import { DESCRICAO_DAS_RESPOSTAS_RAPIDAS, linhasDasRespostasRapidas, MAXIMO_DE_RESPOSTAS_RAPIDAS, RespostasRapidasSchema, type RespostaRapida } from "../botoes-e-cartao.ts";
import {
  conferirBoasVindas,
  conferirEdicaoDeBoasVindas,
  conferirIceBreakers,
  conferirMenu,
  corpoDeApagar,
  corpoDeCriarBoasVindas,
  corpoDeEditarBoasVindas,
  corpoDeIceBreakers,
  corpoDoMenu,
  ITENS_RECOMENDADOS_NO_MENU,
  lerFluxos,
  lerIceBreakers,
  lerMenu,
  linhasDasPerguntas,
  linhasDoMenu,
  MAXIMO_DA_PERGUNTA,
  MAXIMO_DE_ICE_BREAKERS,
  MAXIMO_DE_ITENS_DO_MENU,
  MAXIMO_DO_NOME_DA_BOAS_VINDAS,
  MAXIMO_DO_TITULO_DO_MENU,
  rotuloDoIdioma,
} from "../configuracao-dm.ts";
import type { Contexto } from "../contexto.ts";
import { ErroGraph } from "../erros.ts";
import type { Parametros } from "../graph.ts";
import { registrarEscrita, registrarLeitura, respostaJson } from "../respostas.ts";
import { entreAspas, IdSchema, nomeDaConta } from "./comum.ts";

// 0.10.1: com o login unificado (token de usuário do sistema do portfólio) `me` é o usuário do sistema, não a conta do Instagram: o caminho leva
// o ID da conta, como manda o guia de migração da Meta ("replace /me with the Instagram account ID"; Messenger Profile:
// `POST graph.facebook.com/{ig-user-id}/messenger_profile`; a página das boas-vindas aceita `/<ID da conta>` no lugar de `/me`).
const perfilDe = (ctx: Contexto): string => `${ctx.config.contaId}/messenger_profile`;
const fluxosDe = (ctx: Contexto): string => `${ctx.config.contaId}/welcome_message_flows`;

/** A Meta não achou o campo da configuração da conversa nesta conta: diz o que o dono pode fazer, em vez de "A Meta recusou o pedido". */
export const FRASE_SEM_ACESSO_A_CONVERSA =
  "A Meta não deixou mexer na configuração da conversa (perguntas de abertura, menu e boas-vindas) desta conta. Confira no app do Instagram se a conta permite acesso às mensagens e se a conexão foi feita com a permissão de mensagens; se mudou, conecte de novo. Nada foi alterado.";

function traduzirErroDaConversa(erro: unknown): never {
  const meta = erro instanceof ErroGraph ? (erro.detalhe.mensagem_meta ?? "") : "";
  if (erro instanceof ErroGraph && erro.code === 100 && /nonexisting field|messenger_profile|welcome_message_flows/i.test(meta)) throw new Error(FRASE_SEM_ACESSO_A_CONVERSA);
  throw erro;
}

/** Uma leitura da configuração da conversa, com a frase clara quando a Meta diz que o campo não existe. */
async function lerDaConversa<T>(ctx: Contexto, caminho: string, params: Parametros, signal?: AbortSignal): Promise<T> {
  try {
    return await ctx.graph.get<T>(caminho, params, signal ? { signal } : {});
  } catch (erro) {
    return traduzirErroDaConversa(erro);
  }
}

const AVISO_DE_ANUNCIO = "Só dispara para quem chega por um anúncio de clique para o Direct (Click to Instagram Direct), ligado a esta mensagem no Gerenciador de Anúncios.";
const AVISO_DO_WEBHOOK = "O toque de cada um só chega por webhook: com o webhook com fila ligado, leia com `ig_eventos_recebidos`.";

/** O que cada escrita manda: o caminho, o corpo e, quando há, a query. Fica guardado no pedido e é conferido por hash. */
interface CorpoDeConfiguracao {
  metodo: "POST" | "DELETE";
  caminho: string;
  mensagem: Record<string, unknown>;
  query?: Record<string, string>;
}

async function enviar(ctx: Contexto, c: CorpoDeConfiguracao): Promise<Record<string, unknown>> {
  let r: Record<string, unknown>;
  try {
    r =
      c.metodo === "DELETE"
        ? Object.keys(c.mensagem).length > 0
          ? await ctx.graph.deleteComCorpo<Record<string, unknown>>(c.caminho, c.mensagem, c.query)
          : await ctx.graph.delete<Record<string, unknown>>(c.caminho, c.query)
        : await ctx.graph.post<Record<string, unknown>>(c.caminho, c.mensagem, c.query);
  } catch (erro) {
    return traduzirErroDaConversa(erro);
  }
  return typeof r.flow_id === "string" ? { flow_id: r.flow_id } : { sucesso: r.success ?? true };
}

const PerguntaSchema = z.looseObject({
  pergunta: z.string().describe(`A pergunta que aparece para a pessoa, até ${MAXIMO_DA_PERGUNTA} caracteres`),
  payload: z.string().optional().describe("Opcional: o que chega ao webhook quando a pessoa toca. Sem ele, vale o texto da pergunta"),
});

const ItemDoMenuSchema = z.looseObject({
  tipo: z.string().describe('"web_url" (abre um link https) ou "postback" (manda o payload ao webhook)'),
  titulo: z.string().describe(`Texto do item, até ${MAXIMO_DO_TITULO_DO_MENU} caracteres`),
  url: z.string().optional().describe("Só em web_url: o endereço https que abre"),
  payload: z.string().optional().describe("Só em postback: o que chega ao webhook. Sem ele, vale o título"),
});

const LOCALE = z.string().describe("Idioma e país, como pt_BR ou en_US");

export function registrarConfiguracaoDm(server: McpServer, _base: Contexto): void {
  const conta = (ctx: Contexto) => nomeDaConta(ctx);

  // ================== ice breakers ==================
  registrarLeitura(
    server,
    "ig_ler_ice_breakers",
    {
      title: "Ler os ice breakers",
      description:
        "Lê as perguntas de abertura (ice breakers) que aparecem para quem abre uma conversa nova com a conta: cada pergunta com o seu `payload`, por idioma (sem `locale` é o padrão). Leitura livre, sem formulário. " +
        "Não aparece no computador (a Meta diz que o recurso não existe no desktop).",
      inputSchema: z.strictObject({}),
    },
    async (_args, mcp, ctx) => {
      const r = await lerDaConversa<unknown>(ctx, perfilDe(ctx), { fields: "ice_breakers" }, mcp.mcpReq.signal);
      const conjuntos = lerIceBreakers(r);
      return respostaJson({
        ice_breakers: conjuntos.map((c) => ({ ...(c.locale !== undefined ? { locale: c.locale } : {}), perguntas: c.perguntas })),
        total_de_conjuntos: conjuntos.length,
        ...(conjuntos.length === 0 ? { aviso: "Nenhuma pergunta de abertura configurada." } : {}),
      });
    },
  );

  registrarEscrita(
    server,
    "ig_definir_ice_breakers",
    { destrutiva: false, idempotente: true },
    {
      title: "Definir os ice breakers",
      description:
        `Define as perguntas de abertura (ice breakers) da conta: até ${MAXIMO_DE_ICE_BREAKERS} perguntas frequentes (até ${MAXIMO_DA_PERGUNTA} caracteres cada) que a pessoa toca para começar a conversa. SUBSTITUI as que já estavam no ar. ` +
        "Cada pergunta é `{pergunta, payload?}`; sem `payload`, vale o texto da pergunta. `por_idioma` (opcional) traz outros conjuntos, `[{locale, perguntas}]`, com o idioma no formato pt_BR. " +
        `${AVISO_DO_WEBHOOK} Pede o sim do dono da conta no formulário do app e SÓ envia depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado". ` +
        'Exemplo: "coloca 3 perguntas frequentes na abertura da conversa: horário, preço e como comprar".',
      inputSchema: z.strictObject({
        perguntas: z.array(PerguntaSchema).describe(`De 1 a ${MAXIMO_DE_ICE_BREAKERS} perguntas do conjunto padrão`),
        por_idioma: z.array(z.strictObject({ locale: LOCALE, perguntas: z.array(PerguntaSchema) })).optional().describe("Opcional: um conjunto de perguntas por idioma"),
      }),
    },
    async ({ perguntas, por_idioma }, _mcp, escrever, ctx) => {
      const conjuntos = conferirIceBreakers(perguntas, por_idioma);
      const corpo: CorpoDeConfiguracao = { metodo: "POST", caminho: perfilDe(ctx), mensagem: corpoDeIceBreakers(conjuntos) };
      const total = conjuntos.reduce((s, c) => s + c.perguntas.length, 0);
      const previa = (): Previa => ({
        titulo: `Definir os ice breakers em nome de ${conta(ctx)}`,
        conta: conta(ctx),
        alvo: "perguntas de abertura da conversa",
        detalhes: conjuntos.flatMap((c) => [`${rotuloDoIdioma(c.locale)}:`, ...linhasDasPerguntas(c.perguntas)]),
        registro: `definiu ${total} ${total === 1 ? "ice breaker" : "ice breakers"} em ${conjuntos.length} ${conjuntos.length === 1 ? "idioma" : "idiomas"}`,
        botao: "Definir",
        formulario: {
          blocos: [[`Trocar as perguntas de abertura da conversa de ${conta(ctx)} por:`], ...conjuntos.map((c) => [...(conjuntos.length > 1 ? [`${rotuloDoIdioma(c.locale)}:`] : []), ...linhasDasPerguntas(c.perguntas)])],
          avisos: ["Substitui as perguntas que estão no ar hoje."],
          campo: "Definir ice breakers",
        },
      });
      return escrever("ig_definir_ice_breakers", corpo, previa, (c) => enviar(ctx, c));
    },
  );

  registrarEscrita(
    server,
    "ig_apagar_ice_breakers",
    { destrutiva: true, idempotente: true },
    {
      title: "Apagar os ice breakers",
      description:
        "Apaga todas as perguntas de abertura (ice breakers) da conta. Dá para definir de novo depois, mas o que estava configurado se perde (leia antes com ig_ler_ice_breakers se quiser guardar). " +
        'Pede o sim do dono da conta no formulário do app (a caixa começa desmarcada) e SÓ apaga depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado".',
      inputSchema: z.strictObject({}),
    },
    async (_args, _mcp, escrever, ctx) => {
      const corpo: CorpoDeConfiguracao = { metodo: "DELETE", caminho: perfilDe(ctx), mensagem: corpoDeApagar("ice_breakers") };
      const previa = (): Previa => ({
        titulo: `Apagar os ice breakers em nome de ${conta(ctx)}`,
        conta: conta(ctx),
        alvo: "perguntas de abertura da conversa",
        registro: "apagou os ice breakers",
        detalhes: ["Ação sem volta: as perguntas atuais somem."],
        botao: "Apagar",
        irreversivel: true,
        formulario: { blocos: [[`Apagar todas as perguntas de abertura da conversa de ${conta(ctx)}.`, "Apagar não tem volta."]], campo: "Apagar ice breakers" },
      });
      return escrever("ig_apagar_ice_breakers", corpo, previa, (c) => enviar(ctx, c));
    },
  );

  // ================== menu fixo ==================
  registrarLeitura(
    server,
    "ig_ler_menu",
    {
      title: "Ler o menu fixo",
      description: "Lê o menu fixo (persistent menu) da conversa da conta: os itens de cada idioma (`default` é o padrão), com o título e o link (`web_url`) ou o payload (`postback`). Leitura livre, sem formulário.",
      inputSchema: z.strictObject({}),
    },
    async (_args, mcp, ctx) => {
      const r = await lerDaConversa<unknown>(ctx, perfilDe(ctx), { fields: "persistent_menu" }, mcp.mcpReq.signal);
      const conjuntos = lerMenu(r);
      return respostaJson({ menus: conjuntos, total_de_conjuntos: conjuntos.length, ...(conjuntos.length === 0 ? { aviso: "Nenhum menu fixo configurado." } : {}) });
    },
  );

  registrarEscrita(
    server,
    "ig_definir_menu",
    { destrutiva: false, idempotente: true },
    {
      title: "Definir o menu fixo",
      description:
        `Define o menu fixo (persistent menu) que fica sempre visível na conversa com a conta. SUBSTITUI o que já estava no ar. Cada item é \`{tipo, titulo, url?, payload?}\`: \`web_url\` abre um link https no navegador do app; \`postback\` manda o \`payload\` ao webhook (sem \`payload\`, vale o título). De 1 a ${MAXIMO_DE_ITENS_DO_MENU} itens, título até ${MAXIMO_DO_TITULO_DO_MENU} caracteres; a Meta recomenda até ${ITENS_RECOMENDADOS_NO_MENU}. ` +
        "`por_idioma` (opcional) traz outros menus, `[{locale, itens}]`, com o idioma no formato pt_BR. O menu não muda em tempo real: conversas que já existem só o veem atualizado quando a pessoa atualiza a caixa de entrada. " +
        `${AVISO_DO_WEBHOOK} Pede o sim do dono da conta no formulário do app e SÓ envia depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado". ` +
        'Exemplo: "monta um menu com Loja (link), Falar com atendente e Horário".',
      inputSchema: z.strictObject({
        itens: z.array(ItemDoMenuSchema).describe(`De 1 a ${MAXIMO_DE_ITENS_DO_MENU} itens do menu padrão`),
        por_idioma: z.array(z.strictObject({ locale: LOCALE, itens: z.array(ItemDoMenuSchema) })).optional().describe("Opcional: um menu por idioma"),
      }),
    },
    async ({ itens, por_idioma }, _mcp, escrever, ctx) => {
      const conjuntos = conferirMenu(itens, por_idioma);
      const corpo: CorpoDeConfiguracao = { metodo: "POST", caminho: perfilDe(ctx), mensagem: corpoDoMenu(conjuntos) };
      const total = conjuntos.reduce((s, c) => s + c.itens.length, 0);
      const longo = conjuntos.some((c) => c.itens.length > ITENS_RECOMENDADOS_NO_MENU);
      const previa = (): Previa => ({
        titulo: `Definir o menu fixo em nome de ${conta(ctx)}`,
        conta: conta(ctx),
        alvo: "menu fixo da conversa",
        detalhes: conjuntos.flatMap((c) => [`${rotuloDoIdioma(c.locale)}:`, ...linhasDoMenu(c.itens)]),
        registro: `definiu o menu fixo com ${total} ${total === 1 ? "item" : "itens"} em ${conjuntos.length} ${conjuntos.length === 1 ? "idioma" : "idiomas"}`,
        botao: "Definir",
        formulario: {
          blocos: [[`Trocar o menu fixo da conversa de ${conta(ctx)} por:`], ...conjuntos.map((c) => [...(conjuntos.length > 1 ? [`${rotuloDoIdioma(c.locale)}:`] : []), ...linhasDoMenu(c.itens)])],
          avisos: ["Substitui o menu que está no ar hoje.", ...(longo ? [`Mais de ${ITENS_RECOMENDADOS_NO_MENU} itens: a Meta recomenda até ${ITENS_RECOMENDADOS_NO_MENU}.`] : [])],
          campo: "Definir menu fixo",
        },
      });
      return escrever("ig_definir_menu", corpo, previa, (c) => enviar(ctx, c));
    },
  );

  registrarEscrita(
    server,
    "ig_apagar_menu",
    { destrutiva: true, idempotente: true },
    {
      title: "Apagar o menu fixo",
      description:
        "Apaga o menu fixo (persistent menu) da conversa da conta. Dá para definir de novo depois, mas o que estava configurado se perde (leia antes com ig_ler_menu se quiser guardar). " +
        'Pede o sim do dono da conta no formulário do app (a caixa começa desmarcada) e SÓ apaga depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado".',
      inputSchema: z.strictObject({}),
    },
    async (_args, _mcp, escrever, ctx) => {
      const corpo: CorpoDeConfiguracao = { metodo: "DELETE", caminho: perfilDe(ctx), mensagem: corpoDeApagar("persistent_menu") };
      const previa = (): Previa => ({
        titulo: `Apagar o menu fixo em nome de ${conta(ctx)}`,
        conta: conta(ctx),
        alvo: "menu fixo da conversa",
        registro: "apagou o menu fixo",
        detalhes: ["Ação sem volta: o menu atual some."],
        botao: "Apagar",
        irreversivel: true,
        formulario: { blocos: [[`Apagar o menu fixo da conversa de ${conta(ctx)}.`, "Apagar não tem volta."]], campo: "Apagar menu fixo" },
      });
      return escrever("ig_apagar_menu", corpo, previa, (c) => enviar(ctx, c));
    },
  );

  // ================== boas-vindas ==================
  registrarLeitura(
    server,
    "ig_listar_boas_vindas",
    {
      title: "Listar as mensagens de boas-vindas",
      description:
        "Lista as mensagens de boas-vindas (welcome message flows) da conta, ou uma só com `flow_id`: id, nome, mensagem, plataformas, última alteração e `usado_em_anuncio` (uma mensagem ligada a um anúncio não pode ser editada nem apagada). Leitura livre, sem formulário. " +
        `${AVISO_DE_ANUNCIO}`,
      inputSchema: z.strictObject({
        flow_id: IdSchema.optional().describe("Opcional: o id de uma mensagem específica"),
        limite: z.number().int().min(1).max(100).optional().describe("Opcional: quantas mensagens trazer"),
      }),
    },
    async ({ flow_id, limite }, mcp, ctx) => {
      const r = await lerDaConversa<unknown>(ctx, fluxosDe(ctx), { flow_id, limit: limite }, mcp.mcpReq.signal);
      const fluxos = lerFluxos(r);
      return respostaJson({ fluxos, total: fluxos.length, ...(fluxos.length === 0 ? { aviso: "Nenhuma mensagem de boas-vindas." } : {}) });
    },
  );

  const linhasDaMensagem = (texto: string, respostas: readonly RespostaRapida[]): string[] => [`Texto: ${texto}`, ...linhasDasRespostasRapidas(respostas)];

  registrarEscrita(
    server,
    "ig_criar_boas_vindas",
    { destrutiva: false, idempotente: false },
    {
      title: "Criar uma mensagem de boas-vindas",
      description:
        `Cria uma mensagem de boas-vindas (welcome message flow): o \`texto\` e de 1 a ${MAXIMO_DE_RESPOSTAS_RAPIDAS} \`respostas_rapidas\` que aparecem quando a pessoa chega por um anúncio. ${AVISO_DE_ANUNCIO} Ela não dispara sozinha: depois de criada, é escolhida no anúncio (Gerenciador de Anúncios ou Marketing API). ` +
        `${AVISO_DO_WEBHOOK} Devolve o \`flow_id\`. Pede o sim do dono da conta no formulário do app e SÓ envia depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado".`,
      inputSchema: z.strictObject({
        nome: z.string().describe(`Nome da mensagem, para achá-la depois (até ${MAXIMO_DO_NOME_DA_BOAS_VINDAS} caracteres)`),
        texto: z.string().describe("O texto de boas-vindas, até 1.000 bytes em UTF-8"),
        respostas_rapidas: RespostasRapidasSchema.describe(DESCRICAO_DAS_RESPOSTAS_RAPIDAS),
      }),
    },
    async (args, _mcp, escrever, ctx) => {
      const b = conferirBoasVindas(args);
      const corpo: CorpoDeConfiguracao = { metodo: "POST", caminho: fluxosDe(ctx), mensagem: corpoDeCriarBoasVindas(b) };
      const previa = (): Previa => ({
        titulo: `Criar a mensagem de boas-vindas ${entreAspas(b.nome, 60)} em nome de ${conta(ctx)}`,
        conta: conta(ctx),
        alvo: "mensagem de boas-vindas para anúncios",
        texto: b.texto,
        detalhes: linhasDasRespostasRapidas(b.respostas_rapidas),
        registro: `criou a mensagem de boas-vindas ${entreAspas(b.nome, 60)}`,
        botao: "Criar",
        formulario: {
          blocos: [[`Criar a mensagem de boas-vindas ${entreAspas(b.nome, 60)} de ${conta(ctx)}:`], linhasDaMensagem(b.texto, b.respostas_rapidas)],
          avisos: [AVISO_DE_ANUNCIO],
          campo: "Criar boas-vindas",
        },
      });
      return escrever("ig_criar_boas_vindas", corpo, previa, (c) => enviar(ctx, c));
    },
  );

  /** Lê a mensagem pelo id: o nome e se está num anúncio. Sem achar, recusa antes do formulário. */
  async function acharFluxo(ctx: Contexto, flowId: string, signal: AbortSignal) {
    const r = await lerDaConversa<unknown>(ctx, fluxosDe(ctx), { flow_id: flowId }, signal);
    const achado = lerFluxos(r).find((f) => f.id === flowId) ?? lerFluxos(r)[0];
    if (!achado) throw new Error(`Não achei a mensagem de boas-vindas ${flowId}. Veja os ids em ig_listar_boas_vindas. Nada foi enviado.`);
    return achado;
  }

  registrarEscrita(
    server,
    "ig_editar_boas_vindas",
    { destrutiva: false, idempotente: true },
    {
      title: "Editar uma mensagem de boas-vindas",
      description:
        "Muda o nome e/ou a mensagem de uma mensagem de boas-vindas (`flow_id` de ig_listar_boas_vindas). Para mudar a mensagem, mande `texto` e `respostas_rapidas` JUNTOS (a Meta pede os dois). Uma mensagem que está ligada a um anúncio NÃO pode ser editada: a ferramenta confere antes e recusa. " +
        `${AVISO_DE_ANUNCIO} Pede o sim do dono da conta no formulário do app e SÓ envia depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado".`,
      inputSchema: z.strictObject({
        flow_id: IdSchema.describe("O id da mensagem (de ig_listar_boas_vindas)"),
        nome: z.string().optional().describe("Opcional: o novo nome"),
        texto: z.string().optional().describe("Opcional: o novo texto (junto com `respostas_rapidas`)"),
        respostas_rapidas: RespostasRapidasSchema.optional().describe(`${DESCRICAO_DAS_RESPOSTAS_RAPIDAS}. As novas respostas (junto com \`texto\`)`),
      }),
    },
    async ({ flow_id, ...args }, mcp, escrever, ctx) => {
      const e = conferirEdicaoDeBoasVindas(args);
      const fluxo = await acharFluxo(ctx, flow_id, mcp.mcpReq.signal);
      if (fluxo.usado_em_anuncio === true) throw new Error(`A mensagem ${entreAspas(fluxo.nome ?? flow_id, 60)} está ligada a um anúncio e a Meta não deixa editar. Crie outra com ig_criar_boas_vindas ou tire-a do anúncio. Nada foi enviado.`);
      const corpo: CorpoDeConfiguracao = { metodo: "POST", caminho: fluxosDe(ctx), query: { flow_id }, mensagem: corpoDeEditarBoasVindas(e) };
      const nomeAtual = entreAspas(fluxo.nome ?? flow_id, 60);
      const previa = (): Previa => ({
        titulo: `Editar a mensagem de boas-vindas ${nomeAtual} em nome de ${conta(ctx)}`,
        conta: conta(ctx),
        alvo: "mensagem de boas-vindas para anúncios",
        ...(e.texto !== undefined ? { texto: e.texto } : {}),
        detalhes: [...(e.nome !== undefined ? [`Novo nome: ${e.nome}`] : []), ...(e.respostas_rapidas ? linhasDasRespostasRapidas(e.respostas_rapidas) : [])],
        registro: `editou a mensagem de boas-vindas ${nomeAtual}`,
        botao: "Editar",
        formulario: {
          blocos: [[`Editar a mensagem de boas-vindas ${nomeAtual} de ${conta(ctx)}:`], [...(e.nome !== undefined ? [`Novo nome: ${e.nome}`] : []), ...(e.texto !== undefined && e.respostas_rapidas ? linhasDaMensagem(e.texto, e.respostas_rapidas) : [])]],
          avisos: [AVISO_DE_ANUNCIO],
          campo: "Editar boas-vindas",
        },
      });
      return escrever("ig_editar_boas_vindas", corpo, previa, (c) => enviar(ctx, c));
    },
  );

  registrarEscrita(
    server,
    "ig_apagar_boas_vindas",
    { destrutiva: true, idempotente: false },
    {
      title: "Apagar uma mensagem de boas-vindas",
      description:
        "Apaga uma mensagem de boas-vindas (`flow_id` de ig_listar_boas_vindas). Uma mensagem ligada a um anúncio NÃO pode ser apagada: a ferramenta confere antes e recusa. " +
        'Pede o sim do dono da conta no formulário do app (a caixa começa desmarcada) e SÓ apaga depois dele. Só existe na aba Code: na conversa comum não aparece e responde "Bloqueado".',
      inputSchema: z.strictObject({ flow_id: IdSchema.describe("O id da mensagem (de ig_listar_boas_vindas)") }),
    },
    async ({ flow_id }, mcp, escrever, ctx) => {
      const fluxo = await acharFluxo(ctx, flow_id, mcp.mcpReq.signal);
      const nome = entreAspas(fluxo.nome ?? flow_id, 60);
      if (fluxo.usado_em_anuncio === true) throw new Error(`A mensagem ${nome} está ligada a um anúncio e a Meta não deixa apagar. Tire-a do anúncio primeiro. Nada foi enviado.`);
      const corpo: CorpoDeConfiguracao = { metodo: "DELETE", caminho: fluxosDe(ctx), query: { flow_id }, mensagem: {} };
      const previa = (): Previa => ({
        titulo: `Apagar a mensagem de boas-vindas ${nome} em nome de ${conta(ctx)}`,
        conta: conta(ctx),
        alvo: "mensagem de boas-vindas para anúncios",
        registro: `apagou a mensagem de boas-vindas ${nome}`,
        detalhes: ["Ação sem volta: a mensagem some."],
        botao: "Apagar",
        irreversivel: true,
        formulario: { blocos: [[`Apagar a mensagem de boas-vindas ${nome} de ${conta(ctx)}.`, "Apagar não tem volta."]], campo: "Apagar boas-vindas" },
      });
      return escrever("ig_apagar_boas_vindas", corpo, previa, (c) => enviar(ctx, c));
    },
  );
}
