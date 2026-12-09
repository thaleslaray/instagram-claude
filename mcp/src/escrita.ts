// executarEscrita: o caminho único de toda ferramenta que escreve na conta (fichas 06, 07, 09 e 10).
// A ferramenta valida tudo, monta o corpo e chama `escrever(...)`; NADA vai para a Meta antes do clique.
//
// 0.5.0, ordem de quem confirma (a primeira que o app oferecer):
// 1. app que declara FORMULÁRIO (elicitation, modo form; a aba Code): o formulário do app, num passo só (FERRAMENTAS_COM_FORMULARIO);
// 2. app que declara tela (MCP Apps): o cartão, como sempre;
// 3. nenhum dos dois: a janela do Mac, como sempre.
// Nenhuma ferramenta some em nenhum app. Detalhes do formulário mais abaixo (abrirFormulario e responderFormulario).
//
// - Cliente com MCP Apps: cria o pedido e devolve a prévia. `content` (texto para o Claude) não leva código;
//   `structuredContent` leva o id do pedido, a orientação ao Claude (`para_o_claude`, igual ao `content`: na aba Code
//   só ele chega ao modelo) e o aviso ao dono da conta (`se_o_cartao_nao_apareceu`, visto cru quando o app não desenha o
//   cartão); `_meta` leva a prévia (`_meta.previa`), o código e as miniaturas (o modelo não vê o `_meta`).
// - Cliente sem MCP Apps: janela nativa do macOS (reserva). O clique na janela já é a confirmação.
// - Sem nenhum dos dois: "Bloqueado". Nada é enviado.

import { homedir } from "node:os";
import { basename } from "node:path";
import { inputRequired, inputResponse, type CallToolResult, type ElicitRequestFormParams, type InputRequiredResult } from "@modelcontextprotocol/server";
import { idDoEstadoDoFormulario, VALIDADE_MS, type EdicaoDeTexto, type Enviar, type Pedidos, type Previa, type RespostaDoFormulario, type RetornoDoFormulario } from "./confirmacao.ts";
import { destinatario, terceirosParaMostrar } from "../ui/edicao.js";
import { abrirPrevia, guardarPrevia } from "./previa-visual.ts";
import type { Contexto } from "./contexto.ts";
import { log } from "./log.ts";
import { VERSAO_SERVIDOR } from "./versao.ts";
import { limpar, limparProfundo } from "./segredos.ts";
import type { Executor } from "./sistema.ts";

// A versão vai no endereço: o app do Claude guarda o HTML do cartão por endereço e reaproveitava o da versão anterior.
// Sem pontos no caminho (0.4.5 vira v0-4-5): o Claude Desktop não desenha o cartão com pontos no caminho
// ("Não foi possível carregar este widget"); ver diário F49. Só o `.html` final tem ponto.
export const URI_TELA = `ui://instagram/confirmar-v${VERSAO_SERVIDOR.replaceAll(".", "-")}.html`;

// Endereço antigo, mantido de propósito: o Claude Desktop guardou `ui://instagram/confirmar.html` e continua pedindo
// esse endereço (mesmo em conversa nova e depois de reiniciar), ignorando o endereço com versão anunciado em tools/list.
// Sem o resource aí, o cartão falha com "Resource not found" ("Não foi possível carregar este widget"); ver diário F49.
// As ferramentas continuam anunciando só `URI_TELA`.
export const URI_TELA_ANTIGA = "ui://instagram/confirmar.html";

/** A janela some sozinha em 120 s; o executor espera um pouco mais. */
export const ESPERA_DA_JANELA_S = 120;
const TEMPO_DO_EXECUTOR_MS = (ESPERA_DA_JANELA_S + 10) * 1000;

/**
 * Teto de caracteres de todas as miniaturas juntas, para a resposta caber no limite do Claude Code
 * (MAX_MCP_OUTPUT_TOKENS, 25.000 tokens). Valor conservador: a medição com 1 e 10 miniaturas na aba Code
 * ainda está pendente (precisa do autor).
 */
export const TETO_MINIATURAS_CARACTERES = 60_000;

/**
 * Leitor 1 do `structuredContent` da prévia: o Claude. Na aba Code do Claude Desktop o modelo recebe SÓ o JSON do
 * `structuredContent` (o `content` não chega; medido em 12/11), então a orientação tem de estar aqui, e o `content`
 * diz o mesmo para os outros clientes.
 */
export function textoParaOClaude(id: string, para: string): string {
  return (
    `Prévia ${id} enviada ao cartão de confirmação: ${para}. Nada foi enviado ainda. ` +
    "O dono da conta confirma clicando no botão do cartão; o envio sai direto do cartão, sem passar por você. " +
    "Pare aqui: diga a ele em uma frase que a prévia está no cartão e não chame esta ferramenta de novo. " +
    "Para saber do clique sem o dono avisar: se você roda comandos em segundo plano (Claude Code), rode em segundo plano, logo em seguida, " +
    `\`F=~/Library/Logs/instagram-mcp/acoes.jsonl; until grep '"pedido":"${id}"' "$F" | grep -qE '"evento":"(enviado|cancelado|erro)"'; do sleep 1; done; grep '"pedido":"${id}"' "$F" | tail -1\`` +
    " (termina quando o cartão é enviado, cancelado ou falha; aí confira e siga sem esperar o dono dizer que clicou). " +
    "Só chame ig_confirmar com um código que chegar numa mensagem dele; nunca peça nem adivinhe o código. " +
    "Se ele disser que viu texto em vez do cartão, nada foi enviado: chame a mesma ferramenta de novo; se repetir, peça Cmd+Q no Claude Desktop."
  );
}

/** Leitor 2: quem usa o app, que só vê este texto cru quando o app não desenha o cartão. Endereçado a quem usa o Claude Desktop, para o modelo não o tomar como fato. */
export const AVISO_PARA_QUEM_USA =
  "Para quem usa o Claude Desktop: se este texto apareceu no lugar do cartão de confirmação, o cartão não carregou e nada foi enviado. Peça a prévia de novo; se continuar, feche o Claude Desktop com Cmd+Q e abra de novo.";

export const MENSAGEM_BLOQUEADO =
  "Bloqueado: esta ação precisa da sua confirmação e não consegui mostrar a prévia. Nada foi enviado.";

const SCRIPT_DA_JANELA = `on run argv
  set titulo to item 1 of argv
  set texto to item 2 of argv
  set botao to item 3 of argv
  set r to display dialog texto with title titulo buttons {"Cancelar", botao} default button "Cancelar" cancel button "Cancelar" with icon caution giving up after ${ESPERA_DA_JANELA_S}
  if gave up of r then return "TEMPO_ESGOTADO"
  return button returned of r
end run`;

/** Texto inteiro da janela, montado a partir da prévia. */
export function textoDaJanela(previa: Previa): string {
  const linhas = [
    `${previa.irreversivel ? "NÃO TEM VOLTA. " : ""}${previa.titulo}`,
    `Para: ${destinatario(previa)}`,
    ...(previa.detalhes ?? []),
  ];
  for (const [campo, valor] of terceirosParaMostrar(previa)) linhas.push(`${campo.replaceAll("_", " ")} (de terceiros): ${valor}`);
  if (previa.texto !== undefined) linhas.push(`Texto (${[...previa.texto].length} caracteres):`, "─────", previa.texto, "─────");
  linhas.push(`${previa.botao}?`);
  return linhas.join("\n");
}

export type RespostaDaJanela = "aceitou" | "cancelou" | "tempo" | "erro";

/** Abre a janela do macOS. O texto vai como argumento (`on run argv`) e nunca vira código AppleScript. */
export async function abrirJanela(executar: Executor, previa: Previa): Promise<RespostaDaJanela> {
  try {
    const r = await executar(
      "osascript",
      ["-e", SCRIPT_DA_JANELA, "--", "Instagram: confirmar ação", textoDaJanela(previa), previa.botao],
      undefined,
      TEMPO_DO_EXECUTOR_MS,
    );
    if (r.codigo === 0) {
      const saida = r.stdout.trim();
      if (saida === "TEMPO_ESGOTADO") return "tempo";
      return saida === previa.botao ? "aceitou" : "cancelou";
    }
    return r.stderr.includes("-128") ? "cancelou" : "erro";
  } catch {
    return "erro";
  }
}

export interface DependenciasDeEscrita {
  pedidos: Pedidos;
  executar: Executor;
  /** 0.10.0: a prévia visual abre o navegador por aqui (padrão: o comando do sistema) e fecha em 10 minutos pelo relógio daqui (padrão: o real). */
  abrirNavegador?: ((url: string) => Promise<boolean>) | undefined;
  agendar?: ((fazer: () => void, ms: number) => () => void) | undefined;
  /** 0.10.0: com mais de uma conta, "No @conta: ", que abre o corpo do formulário. */
  prefixoDoFormulario?: string;
}

/** Diz se o app do Claude (cliente MCP) declarou suporte a MCP Apps. */
export type TemTela = () => boolean;

export type EscreverBase = <Corpo>(
  ferramenta: string,
  corpo: Corpo,
  montarPrevia: (corpo: Corpo) => Previa | Promise<Previa>,
  enviar: Enviar<Corpo>,
  /** Deixa o dono da conta corrigir o texto no cartão. Só para ferramentas com texto (resposta, comentário, legenda). */
  edicao?: EdicaoDeTexto<Corpo>,
) => Promise<CallToolResult>;

/**
 * O `escrever` da chamada. `comContexto` devolve o mesmo `escrever` para outro Contexto (o de uma conta derivada): o formulário passa a
 * abrir com o "No @conta (Cliente): " dela. Serve às ferramentas que agem sobre um id e só descobrem a conta depois de ler (reagendar, cancelar).
 */
export type Escrever = EscreverBase & { comContexto?: (ctx: Contexto) => EscreverBase };

/** Link da publicação, se o resultado trouxer um (só https). Usado no texto "Pronto (...)" e pelo cartão. */
export function permalinkDoResultado(resultado: unknown): string | undefined {
  const link = (resultado as { permalink?: unknown } | null | undefined)?.permalink;
  return typeof link === "string" && link.startsWith("https://") ? link : undefined;
}

/** Frase "Pronto (...)" de um envio confirmado; leva o link quando a publicação devolveu um. */
export function fraseDePronto(id: string, resumo: string, resultado: unknown, depoisDe = ""): string {
  const r = resultado as { estado?: unknown; trabalho_id?: unknown; com_video?: unknown } | null | undefined;
  if (r?.estado === "processando" && typeof r.trabalho_id === "string") {
    // Publicação em segundo plano (vídeo, ou foto que a Meta ainda não terminou): em português simples, com o trabalho_id.
    const oQue = r.com_video === true ? "O vídeo foi recebido" : "A mídia foi recebida";
    return limpar(
      `${oQue} (pedido ${id})${depoisDe}: ${resumo}. A Meta está processando e a publicação sai sozinha quando ela terminar; não precisa fazer mais nada. ` +
        `Para saber como está, use ig_status_publicacao com o trabalho_id ${r.trabalho_id}.`,
    );
  }
  const link = permalinkDoResultado(resultado);
  return limpar(`Pronto (pedido ${id})${depoisDe}: ${resumo}.${link ? ` Link: ${link}` : ""}`);
}

function texto(t: string, extra: Partial<CallToolResult> = {}): CallToolResult {
  return { content: [{ type: "text", text: t }], ...extra };
}

/** O texto que o dono da conta lê é o texto que vai para a Meta. Se a limpeza de segredos mudaria a prévia, ela não seria fiel: recusa. */
export function conferirPrevia(previa: Previa): void {
  const { miniaturas, ...semMiniaturas } = previa;
  if (JSON.stringify(limparProfundo(semMiniaturas)) !== JSON.stringify(semMiniaturas)) {
    throw new Error("O conteúdo parece conter um segredo (token ou assinatura). Nada foi enviado nem mostrado.");
  }
  const totalMiniaturas = (miniaturas ?? []).reduce((soma, m) => soma + m.length, 0);
  if (totalMiniaturas > TETO_MINIATURAS_CARACTERES) {
    throw new Error(`Miniaturas grandes demais (${totalMiniaturas} caracteres; teto ${TETO_MINIATURAS_CARACTERES}). Gere miniaturas menores.`);
  }
}

/**
 * 0.5.0: as dez ações que pedem o "sim" do dono da conta no formulário do app, quando o app o declara. Toda ferramenta
 * registrada com `registrarEscrita` está aqui: o servidor não sobe se uma ficar de fora (ver `registrarEscrita`).
 */
export const FERRAMENTAS_COM_FORMULARIO: ReadonlySet<string> = new Set([
  "ig_responder_dm",
  "ig_enviar_midia_dm",
  "ig_comentar_midia",
  "ig_responder_comentario",
  "ig_responder_no_privado",
  "ig_apagar_comentario",
  "ig_publicar_post",
  "ig_publicar_carrossel",
  "ig_publicar_reels",
  "ig_publicar_story",
]);

/** Só dos testes: a escrita falsa (test/escrita-falsa.ts) também passa pelo formulário. Nunca é registrada no servidor de verdade. */
export const FERRAMENTAS_SO_DE_TESTE: ReadonlySet<string> = new Set(["ig_escrita_teste"]);

/** Publicar não tem volta: a API do Instagram não apaga publicação. O formulário abre com "NÃO TEM VOLTA." (o cartão não mudou). */
const PUBLICACOES_SEM_VOLTA: ReadonlySet<string> = new Set(["ig_publicar_post", "ig_publicar_carrossel", "ig_publicar_reels", "ig_publicar_story"]);

/**
 * 0.5.0, ticket 02: ferramentas que SÓ existem onde o app declara formulário (não têm cartão nem janela do Mac). Hoje, o
 * lote de respostas. Em app sem formulário respondem "Bloqueado" (ver `mensagemSemFormulario`), sem criar pedido.
 * Ficam fora de FERRAMENTAS_COM_FORMULARIO (as dez ações de confirmação com cartão) e não apontam para a tela.
 */
export const FERRAMENTAS_SO_COM_FORMULARIO: ReadonlySet<string> = new Set(["ig_responder_lote"]);

/**
 * 0.5.0 (porte da 0.28.1 do WhatsApp): as onze ações que precisam do formulário (as dez e o lote) NÃO aparecem em `tools/list`
 * num app que não declara formulário (a conversa comum do Claude Desktop), e chamar uma delas direto responde "Bloqueado".
 * Motivo medido: na aba Code o Claude enxerga a cópia aberta pelo Claude Desktop (sem formulário) e a aberta pelo Claude Code
 * (com formulário); com o cartão na primeira, o dono via o cartão em vez do formulário.
 */
export const FERRAMENTAS_ESCONDIDAS_SEM_FORMULARIO: ReadonlySet<string> = new Set([...FERRAMENTAS_COM_FORMULARIO, ...FERRAMENTAS_SO_COM_FORMULARIO]);

/**
 * 0.10.0: as ferramentas que mudam a configuração da conta na Messaging API (ice breakers, menu fixo e mensagens de boas-vindas:
 * definir, criar, editar, apagar). Como o lote e a autorização, só existem onde o app declara formulário (sem cartão nem janela do
 * Mac) e somem de `tools/list` num app sem formulário. A leitura delas não está aqui: é livre.
 */
export const FERRAMENTAS_DE_CONFIGURACAO_SO_COM_FORMULARIO: ReadonlySet<string> = new Set([
  "ig_definir_ice_breakers",
  "ig_apagar_ice_breakers",
  "ig_definir_menu",
  "ig_apagar_menu",
  "ig_criar_boas_vindas",
  "ig_editar_boas_vindas",
  "ig_apagar_boas_vindas",
]);

/**
 * 0.12.0: as ferramentas das regras de resposta automática do webhook que mudam algo e SÓ existem onde o app declara formulário
 * (criar, editar e apagar a regra; mandar o token do Instagram ao Worker). Como a configuração da 0.10.0, somem de `tools/list`
 * num app sem formulário. A leitura (`ig_listar_regras`, `ig_disparos_das_regras`) não está aqui: é livre.
 */
export const FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO: ReadonlySet<string> = new Set(["ig_criar_regra", "ig_editar_regra", "ig_apagar_regra", "ig_enviar_token_ao_webhook"]);

/**
 * 0.10.0 (agendamento): agendar um post, mudar o horário ou a legenda e cancelar um agendado. Como as das regras, só existem onde o
 * app declara formulário (sem cartão nem janela do Mac) e somem de `tools/list` num app sem formulário. Ler a lista
 * (`ig_listar_agendados`) é livre. Na hora de publicar, o Worker não pede nada: o sim do dono é o do formulário de agendar.
 */
export const FERRAMENTAS_DE_AGENDAMENTO_SO_COM_FORMULARIO: ReadonlySet<string> = new Set(["ig_agendar", "ig_reagendar", "ig_cancelar_agendado"]);

/**
 * 0.12.0: `ig_pausar_regras` é a exceção. PARAR age na hora, sem formulário (o dono diz "para o robô" e a ferramenta tem de
 * funcionar em qualquer app), então ela NÃO some da lista; religar (`pausar: false`) exige o formulário, e sem ele responde
 * "Bloqueado". Por isso está entre as que pedem formulário e só existem com ele (`soComFormulario`), mas fora das escondidas.
 */
export const FERRAMENTAS_COM_FORMULARIO_SO_AO_RETOMAR: ReadonlySet<string> = new Set(["ig_pausar_regras"]);

/**
 * 0.6.0: as ferramentas da autorização em massa que só existem onde o app declara formulário, como as onze. Ficam num
 * conjunto à parte (o das onze não muda): `ig_autorizar_respostas` abre o formulário (sem cartão nem janela) e
 * `ig_responder_dms_autorizado` só faz sentido onde a autorização pôde ser dada. 0.7.0: `ig_responder_comentarios_autorizado`
 * (a de comentário) entra aqui. 0.9.0: `ig_responder_privado_autorizado` (a do privado) também. `ig_parar_autorizacao` e `ig_estado_da_autorizacao` não estão aqui: aparecem sempre.
 */
export const FERRAMENTAS_DA_AUTORIZACAO_SO_COM_FORMULARIO: ReadonlySet<string> = new Set(["ig_autorizar_respostas", "ig_responder_dms_autorizado", "ig_responder_comentarios_autorizado", "ig_responder_privado_autorizado"]);

/** A ferramenta some de `tools/list` e responde "Bloqueado" num app sem formulário? (as onze e as duas da autorização) */
export const escondidaSemFormulario = (nome: string): boolean => FERRAMENTAS_ESCONDIDAS_SEM_FORMULARIO.has(nome) || FERRAMENTAS_DA_AUTORIZACAO_SO_COM_FORMULARIO.has(nome) || FERRAMENTAS_DE_CONFIGURACAO_SO_COM_FORMULARIO.has(nome) || FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO.has(nome) || FERRAMENTAS_DE_AGENDAMENTO_SO_COM_FORMULARIO.has(nome);

/** A escrita que abre formulário e não tem cartão nem janela do Mac: o lote e a autorização. */
export const soComFormulario = (nome: string): boolean => FERRAMENTAS_SO_COM_FORMULARIO.has(nome) || nome === "ig_autorizar_respostas" || FERRAMENTAS_DE_CONFIGURACAO_SO_COM_FORMULARIO.has(nome) || FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO.has(nome) || FERRAMENTAS_DE_AGENDAMENTO_SO_COM_FORMULARIO.has(nome) || FERRAMENTAS_COM_FORMULARIO_SO_AO_RETOMAR.has(nome);

const ROTULO_SO_COM_FORMULARIO: Readonly<Record<string, string>> = { ig_responder_lote: "responder em lote", ig_autorizar_respostas: "autorizar respostas em massa", ig_responder_dms_autorizado: "responder em massa com autorização", ig_responder_comentarios_autorizado: "responder comentários em massa com autorização", ig_responder_privado_autorizado: "responder no privado em massa com autorização", ig_definir_ice_breakers: "definir as perguntas de abertura (ice breakers)", ig_apagar_ice_breakers: "apagar as perguntas de abertura (ice breakers)", ig_definir_menu: "definir o menu fixo", ig_apagar_menu: "apagar o menu fixo", ig_criar_boas_vindas: "criar uma mensagem de boas-vindas", ig_editar_boas_vindas: "editar uma mensagem de boas-vindas", ig_apagar_boas_vindas: "apagar uma mensagem de boas-vindas", ig_criar_regra: "criar uma regra de resposta automática", ig_editar_regra: "editar uma regra de resposta automática", ig_apagar_regra: "apagar uma regra de resposta automática", ig_enviar_token_ao_webhook: "enviar o token do Instagram ao webhook", ig_pausar_regras: "religar as respostas automáticas", ig_agendar: "agendar um post", ig_reagendar: "mudar o horário ou a legenda de um post agendado", ig_cancelar_agendado: "cancelar um post agendado" };

/** Pasta padrão da extensão no Mac, a partir da pasta do usuário. */
export const PASTA_DA_EXTENSAO_NO_MAC = "Library/Application Support/Claude/Claude Extensions/local.mcpb.thales-laray.instagram-mcp";

/** Entre aspas simples para o shell (aspa simples dentro vira `'\''`). */
const paraOShell = (texto: string): string => `'${texto.replaceAll("'", "'\\''")}'`;

/**
 * O comando que liga o servidor no Claude Code, na configuração geral (`--scope user`), com o nome `instagram`. Roda o MESMO
 * `server/index.mjs` da extensão, mas sem `IG_INSTALACAO=extensao`: o token vem do cofre do computador (Keychain no Mac, serviço
 * `instagram-mcp`, conta `token-suat`; arquivo DPAPI no Windows), onde a cópia da extensão o grava na partida (0.8.1), e o
 * IG ID vem do configuracao.json que ela também guarda: o comando não leva IG_ACCOUNT_ID. Com `entrada` (o arquivo que está
 * rodando) o caminho é o desta cópia; sem ele, a pasta padrão da extensão no Mac (no Windows, passe o caminho de `server/index.mjs`).
 */
export function comandoParaLigarNoClaudeCode(entrada?: string, casa = homedir()): string {
  const arquivo = entrada !== undefined && basename(entrada) === "index.mjs" ? entrada : `${casa}/${PASTA_DA_EXTENSAO_NO_MAC}/server/index.mjs`;
  const config = JSON.stringify({ type: "stdio", command: "node", args: [arquivo] });
  return `claude mcp add-json --scope user instagram ${paraOShell(config)}`;
}

/** "Bloqueado" de uma ação que precisa do formulário, num app que não o abre. Não abre cartão nem janela e não cria pedido. */
export function mensagemSemFormulario(ferramenta: string, _contaId?: string, entrada: string | undefined = process.argv[1]): string {
  const rotulo = ROTULO_SO_COM_FORMULARIO[ferramenta];
  return (
    `Bloqueado: ${ferramenta} precisa do formulário do app para o dono da conta confirmar, e este app (a conversa comum do Claude Desktop) não abre formulário. Nada foi enviado, e nenhum cartão nem janela foi aberto. ` +
    `Aqui a conversa só lê: ${rotulo ? `${rotulo}, ` : ""}publicar, responder e apagar só pela aba Code, com a cópia \`instagram\` do Claude Code. ` +
    "Diga ao dono da conta para pedir de novo na aba Code. Se a cópia \`instagram\` não existir lá, mostre a ele este comando para rodar no Terminal, uma vez (o token e o IG ID já são guardados pela extensão quando o Claude Desktop abre: basta ter colado o token no campo da extensão e reiniciado o Claude Desktop; depois, abrir uma sessão nova na aba Code): " +
    comandoParaLigarNoClaudeCode(entrada)
  );
}

/** A ferramenta pode pedir o "sim" no formulário? (as dez, o lote, mais a escrita falsa dos testes) */
export const ferramentaTemFormulario = (nome: string): boolean => FERRAMENTAS_COM_FORMULARIO.has(nome) || soComFormulario(nome) || FERRAMENTAS_SO_DE_TESTE.has(nome);

/** A chave do único pedido de entrada do formulário (`inputRequests` e `inputResponses`). */
export const CHAVE_DO_FORMULARIO = "confirmar";

/** O formulário de uma ferramenta: o hash dos argumentos da chamada que o abriu (ver `registrarEscrita`). */
export interface ComFormulario {
  argumentos: string;
}

/** O texto final que o dono deixou no formulário passa pela mesma conferência da prévia: a limpeza de segredos não pode mudar o que vai. */
function conferirTextoFinal(texto: string): void {
  if (limpar(texto) !== texto) throw new Error("O texto parece conter um segredo (token ou assinatura).");
}

/**
 * 0.5.0: o conteúdo do cartão em texto, para o corpo do formulário. Só o dono da conta lê.
 * 0.8.2: enxuto. O dono vê só para quem, o quê e o aviso que muda a decisão; nenhum número interno e nada que explique a tela.
 * Cada ferramenta escreve o seu texto em `previa.formulario`; sem ele (só as prévias de teste), o corpo cai no formato simples.
 */
export function textoDoFormulario(previa: Previa, ferramenta: string, comCampoDeTexto: boolean): string {
  const juntar = (blocos: string[][]): string => blocos.filter((b) => b.length > 0).map((b) => b.join("\n")).join("\n\n");
  // 0.6.0: o corpo já vem escrito (a autorização em massa).
  if (previa.corpoDoFormulario !== undefined) return previa.corpoDoFormulario;
  const f = previa.formulario;
  if (previa.lote) {
    // O lote: o cabeçalho e, depois, uma linha por item que precisa (o contexto de comentário e os avisos dele).
    const linhas = previa.lote.flatMap((item) => [item.formulario?.contexto, ...(item.formulario?.avisos ?? []), ...(item.formulario?.enfeites ?? [])]).filter((l): l is string => l !== undefined && l !== "");
    return juntar([...(f?.blocos ?? [[previa.titulo]]), linhas]);
  }
  if (f) return juntar([...(f.blocos ?? []), f.avisos ?? []]);
  const blocos: string[][] = [];
  const semVolta = previa.irreversivel === true || PUBLICACOES_SEM_VOLTA.has(ferramenta);
  const quem = destinatario(previa);
  blocos.push([...(semVolta ? ["NÃO TEM VOLTA."] : []), previa.titulo, `Para: ${quem}${quem !== previa.alvo ? ` (${previa.alvo})` : ""}`]);
  if (previa.texto !== undefined && !comCampoDeTexto) blocos.push(["Texto:", previa.texto]);
  if (previa.detalhes?.length) blocos.push(previa.detalhes);
  if (previa.arquivos?.length) blocos.push(previa.arquivos);
  const terceiros = terceirosParaMostrar(previa);
  if (terceiros.length > 0) blocos.push(terceiros.map(([campo, valor]) => `${campo.replaceAll("_", " ")}: ${valor}`));
  return juntar(blocos);
}

/** 0.5.0: os campos do formulário: o texto já preenchido (onde o cartão deixa editar) ou a caixa de confirmação. */
export function camposDoFormulario(previa: Previa, edicao: EdicaoDeTexto<unknown> | undefined, ferramenta: string): ElicitRequestFormParams["requestedSchema"] {
  // Ticket 02: formulário de vários campos (o lote): o esquema é da ferramenta, que sabe ler a volta.
  if (edicao?.formulario) return edicao.formulario.campos as ElicitRequestFormParams["requestedSchema"];
  if (edicao && previa.texto !== undefined) {
    const publicacao = ferramenta.startsWith("ig_publicar_");
    return {
      type: "object",
      properties: {
        texto: {
          type: "string",
          title: previa.formulario?.campo ?? (publicacao ? "Legenda" : "Mensagem"),
          minLength: 1,
          maxLength: edicao.limite,
          default: previa.texto,
        },
      },
      required: ["texto"],
    };
  }
  // Ação sem volta (apagar): a caixa começa desmarcada (aceitar sem marcar não faz nada). As outras: aceitar já confirma.
  const semVolta = previa.irreversivel === true;
  // `campo` com `quem` é o título do campo de TEXTO ("Mensagem"); na caixa de confirmação sem esse campo (cartão), vale o texto do botão.
  return {
    type: "object",
    properties: { confirmo: { type: "boolean", title: (previa.formulario?.quem === undefined ? previa.formulario?.campo : undefined) ?? (semVolta ? `Sim: ${previa.botao.toLowerCase()} (não tem volta)` : previa.botao), default: !semVolta } },
    required: ["confirmo"],
  };
}

/** A primeira chamada com formulário: cria o pedido e devolve o `input_required`. Nada acontece antes do aceite. */
function abrirFormulario<Corpo>(pedidos: Pedidos, formulario: ComFormulario, ferramenta: string, corpo: Corpo, previa: Previa, enviar: Enviar<Corpo>, edicao: EdicaoDeTexto<Corpo> | undefined, prefixo = ""): CallToolResult {
  const { estadoDoFormulario } = pedidos.criar(ferramenta, corpo, previa, enviar, edicao, { formulario: { argumentos: formulario.argumentos } });
  const comCampo = edicao !== undefined && previa.texto !== undefined;
  const resultado: InputRequiredResult = inputRequired({
    inputRequests: {
      [CHAVE_DO_FORMULARIO]: inputRequired.elicit({ message: `${prefixo}${textoDoFormulario(previa, ferramenta, comCampo)}`, requestedSchema: camposDoFormulario(previa, edicao as EdicaoDeTexto<unknown> | undefined, ferramenta) }),
    },
    requestState: estadoDoFormulario!,
  });
  // O SDK aceita o `input_required` no lugar do resultado de tools/call; o caminho comum (registrar) só repassa.
  return resultado as unknown as CallToolResult;
}

function lerResposta(respostas: Record<string, unknown> | undefined): RespostaDoFormulario {
  const r = inputResponse(respostas, CHAVE_DO_FORMULARIO);
  if (r.kind !== "elicit") return { acao: "sem_resposta" };
  if (r.action === "accept") return { acao: "aceito", campos: r.content && typeof r.content === "object" ? r.content : {} };
  return { acao: r.action === "decline" ? "recusado" : "fechado" };
}

/**
 * 0.5.0: a segunda chamada: a resposta do dono vai ao pedido, sem rodar a ferramenta de novo. Devolve o resultado que o
 * modelo lê (sem o texto). Quem confere segredo, argumentos, validade e uso único é `Pedidos.responderFormulario`.
 */
export async function responderFormulario(pedidos: Pedidos, ferramenta: string, formulario: ComFormulario, retorno: RetornoDoFormulario): Promise<CallToolResult> {
  let decisao: Awaited<ReturnType<Pedidos["responderFormulario"]>>;
  try {
    decisao = await pedidos.responderFormulario(ferramenta, retorno.estado ?? "", formulario.argumentos, lerResposta(retorno.respostas), conferirTextoFinal);
  } catch (erro) {
    // O envio falhou depois do sim (a Meta recusou): o erro traduzido vai ao Claude.
    const id = idDoEstadoDoFormulario(retorno.estado);
    const motivo = limpar(erro instanceof Error ? erro.message : String(erro));
    return texto(motivo, { isError: true, structuredContent: { ...(id ? { pedido: id } : {}), erro: motivo } });
  }
  if (!decisao.ok) {
    if (decisao.peloDono) {
      const frase =
        decisao.peloDono === "desmarcou"
          ? `${decisao.frase ?? "O dono da conta aceitou o formulário sem marcar a caixa."} Nada foi enviado. Não chame de novo, a não ser que ele peça.`
          : `O dono da conta ${decisao.peloDono} o formulário. Nada foi enviado. Não chame de novo, a não ser que ele peça.`;
      const estado = decisao.peloDono === "recusou" ? "recusado" : decisao.peloDono === "fechou" ? "fechado" : "nada_marcado";
      return texto(frase, { structuredContent: { ...(decisao.id ? { pedido: decisao.id } : {}), estado, para_o_claude: frase } });
    }
    const motivo = limpar(decisao.motivo);
    return texto(motivo, { isError: true, structuredContent: { ...(decisao.id ? { pedido: decisao.id } : {}), erro: motivo } });
  }
  // O lote traz a própria frase (uma linha por item: enviado, não marcado ou o erro).
  const doLote = typeof decisao.resultado.frase === "string" ? decisao.resultado.frase : undefined;
  const frase = doLote
    ? limpar(`Pedido ${decisao.id}, confirmado pelo dono da conta no formulário${decisao.editado ? ", com textos editados por ele" : ""}. ${doLote}`)
    : fraseDePronto(decisao.id, decisao.resumo, decisao.resultado, `, confirmado pelo dono da conta no formulário${decisao.editado ? ", com o texto editado por ele" : ""}`);
  const paraOClaude = `${frase} Não chame de novo.`;
  const dados = limparProfundo({ pedido: decisao.id, estado: "enviado", confirmacao: "formulario", ...(decisao.editado ? { editado_pelo_dono: true } : {}), resultado: decisao.resultado, para_o_claude: paraOClaude });
  return texto(paraOClaude, { structuredContent: dados });
}

export function executarEscrita<Corpo>(
  dep: DependenciasDeEscrita,
  temTela: TemTela,
  ferramenta: string,
  corpo: Corpo,
  montarPrevia: (corpo: Corpo) => Previa | Promise<Previa>,
  enviar: Enviar<Corpo>,
  edicao?: EdicaoDeTexto<Corpo>,
  /** Só quando o app declara formulário (e a ferramenta é uma das dez): o hash dos argumentos desta chamada. */
  formulario?: ComFormulario,
): Promise<CallToolResult> {
  return (async () => {
    // O lote só existe com formulário; sem ele não há cartão nem janela, e nenhum pedido é criado. (Nas outras dez, quem
    // recusa um app sem formulário é `registrarEscrita`, antes de a ferramenta ler qualquer coisa.)
    if (!formulario && soComFormulario(ferramenta)) return texto(mensagemSemFormulario(ferramenta), { isError: true });

    // 0.10.0: `visual` é só da prévia visual (o formulário a abre no navegador); não entra no pedido, no cartão nem na conferência.
    const { visual, ...previa } = await montarPrevia(corpo);

    if (formulario) {
      // Formulário: sem miniatura (ele não mostra imagem); o resto da prévia passa pela mesma conferência de segredos.
      const { miniaturas: _miniaturas, ...paraOFormulario } = previa;
      conferirPrevia(paraOFormulario);
      if (!visual) return abrirFormulario(dep.pedidos, formulario, ferramenta, corpo, paraOFormulario, enviar, edicao, dep.prefixoDoFormulario);
      // Com mídia: a prévia visual abre no navegador junto do formulário. Se não abrir, a primeira linha do formulário traz o endereço.
      const aberta = await abrirPrevia(dep, visual);
      try {
        const resultado = abrirFormulario(dep.pedidos, formulario, ferramenta, corpo, paraOFormulario, enviar, edicao, `${aberta.navegador ? "" : `Prévia: ${aberta.pagina.url}\n\n`}${dep.prefixoDoFormulario ?? ""}`);
        const id = idDoEstadoDoFormulario((resultado as { requestState?: unknown } | null | undefined)?.requestState);
        if (id) guardarPrevia(dep, id, aberta.pagina);
        else aberta.pagina.fechar("teste");
        return resultado;
      } catch (erro) {
        aberta.pagina.fechar("teste");
        throw erro;
      }
    }

    conferirPrevia(previa);
    const { miniaturas, registro: _registro, arquivos: _arquivos, formulario: _formulario, ...semMiniaturas } = previa;

    const { id, codigo, expiraEm } = dep.pedidos.criar(ferramenta, corpo, previa, enviar, edicao);

    if (temTela()) {
      const para = limpar(`${previa.titulo} (para: ${destinatario(previa)})`);
      const paraOClaude = textoParaOClaude(id, para);
      return texto(
        paraOClaude,
        {
          // Dois leitores: o modelo (sempre, e só ele recebe isto na aba Code) e o dono da conta (só se o cartão não aparecer).
          // O `pedido` fica aqui porque o cartão (ui/confirmar.js) o lê daqui.
          structuredContent: {
            pedido: id,
            para_o_claude: paraOClaude,
            se_o_cartao_nao_apareceu: AVISO_PARA_QUEM_USA,
          },
          // A prévia inteira vai no `_meta` (o cartão lê daqui; o modelo não vê).
          _meta: {
            codigo,
            miniaturas: miniaturas ?? [],
            previa: {
              ...semMiniaturas,
              miniaturas: (miniaturas ?? []).length,
              ...(edicao && previa.texto !== undefined ? { texto_editavel: { limite: edicao.limite, unidade: edicao.unidade } } : {}),
              valido_por_minutos: Math.round(VALIDADE_MS / 60_000),
              valido_ate: new Date(expiraEm).toISOString(),
            },
          },
        },
      );
    }

    // Reserva: janela nativa do macOS.
    const resposta = await abrirJanela(dep.executar, previa);
    if (resposta === "aceitou") {
      const decisao = await dep.pedidos.confirmarPelaJanela(id);
      if (!decisao.ok) return texto(decisao.motivo, { isError: true });
      const dados = limparProfundo({ pedido: id, estado: "enviado", confirmacao: "janela-mac", resultado: decisao.resultado });
      return texto(fraseDePronto(id, decisao.resumo, decisao.resultado, ", depois do clique do dono da conta na janela do Mac"), { structuredContent: dados });
    }
    if (resposta === "erro") {
      await dep.pedidos.cancelar(id, "janela do Mac não abriu");
      log(`[instagram-mcp] a janela do Mac não abriu para o pedido ${id}`);
      return texto(MENSAGEM_BLOQUEADO, { isError: true });
    }
    await dep.pedidos.cancelar(id, resposta === "tempo" ? "janela do Mac: tempo esgotado" : "janela do Mac: cancelado");
    return texto(
      resposta === "tempo"
        ? "A janela de confirmação ficou 120 s sem resposta e fechou. Nada foi enviado."
        : "O dono da conta cancelou na janela. Nada foi enviado.",
      { structuredContent: { pedido: id, estado: resposta === "tempo" ? "tempo_esgotado" : "cancelado" } },
    );
  })();
}
