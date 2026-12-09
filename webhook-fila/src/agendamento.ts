// Agendamento de posts (0.10.0, etapa C2): o pedido de publicação que o conector manda, a conferência dele (o Worker não confia no
// cliente) e os parâmetros que a Graph recebe. Os campos e os parâmetros são os mesmos que o conector usa em `ig_publicar_*`
// (`mcp/src/publicacao.ts`): o que o conector faz com o Mac ligado, o Worker faz às escondidas, a partir de endereços https.

export type TipoDePublicacao = "post" | "carrossel" | "reels" | "story";

export interface ItemDoPedido {
  /** O endereço público que a Meta vai baixar (https). Arquivo do computador já foi hospedado pelo conector. */
  url: string;
  tipo: "IMAGE" | "VIDEO";
  /** Texto alternativo (só post e carrossel). */
  alt?: string;
}

export interface Marcacao {
  usuario: string;
  x?: number;
  y?: number;
}

/** Enquete (de 2 a 4 opções) ou pergunta nos comentários, anexada à legenda (post, carrossel e Reels). */
export type Complemento = { tipo: "enquete"; opcoes: string[]; duracao_estendida: boolean } | { tipo: "pergunta" };

export interface PedidoDePublicacao {
  tipo: TipoDePublicacao;
  itens: ItemDoPedido[];
  legenda?: string;
  /** Só Reels: a capa, em JPEG (https). */
  capa_url?: string;
  /** Só Reels: um instante do vídeo (ms) como capa, quando não há `capa_url`. */
  capa_ms?: number;
  /** Só Reels: aparece também no feed (padrão true). */
  mostrar_no_feed?: boolean;
  nome_do_audio?: string;
  marcacoes?: Marcacao[];
  local_id?: string;
  colaboradores?: string[];
  feito_com_ia?: boolean;
  complemento?: Complemento;
}

export class ErroDeAgendamento extends Error {
  override name = "ErroDeAgendamento";
}

export const MAXIMO_DE_ITENS_DO_CARROSSEL = 20;
export const MAXIMO_DA_LEGENDA = 2_200;
const MAXIMO_DA_URL = 2_048;
const CAMPOS = new Set(["tipo", "itens", "legenda", "capa_url", "capa_ms", "mostrar_no_feed", "nome_do_audio", "marcacoes", "local_id", "colaboradores", "feito_com_ia", "complemento"]);

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const letras = (t: string): number => [...t].length;

function urlHttps(valor: unknown, de: string): string {
  if (typeof valor !== "string" || valor.length === 0 || valor.length > MAXIMO_DA_URL) throw new ErroDeAgendamento(`${de}: mande um endereço https (até ${MAXIMO_DA_URL} caracteres).`);
  let url: URL;
  try {
    url = new URL(valor);
  } catch {
    throw new ErroDeAgendamento(`${de}: o endereço não é válido.`);
  }
  if (url.protocol !== "https:") throw new ErroDeAgendamento(`${de}: só aceito endereço https.`);
  if (url.username !== "" || url.password !== "") throw new ErroDeAgendamento(`${de}: o endereço não pode ter usuário nem senha.`);
  return url.toString();
}

/** Confere o complemento da legenda: ou enquete (2 a 4 opções de 1 a 25 caracteres) ou pergunta nos comentários. */
function conferirComplemento(bruto: unknown, legenda: string | undefined, tipo: TipoDePublicacao): Complemento {
  if (!ehObjeto(bruto)) throw new ErroDeAgendamento("`complemento` precisa ser um objeto.");
  if (tipo === "story") throw new ErroDeAgendamento("Story não aceita enquete nem pergunta nos comentários.");
  if (legenda === undefined || legenda.trim() === "") throw new ErroDeAgendamento("A enquete e a pergunta nos comentários precisam de legenda: ela é a pergunta.");
  if (bruto.tipo === "pergunta") {
    if (Object.keys(bruto).some((k) => k !== "tipo")) throw new ErroDeAgendamento("O complemento `pergunta` só tem o campo `tipo`.");
    return { tipo: "pergunta" };
  }
  if (bruto.tipo !== "enquete") throw new ErroDeAgendamento("O complemento é `enquete` ou `pergunta`.");
  if (Object.keys(bruto).some((k) => !["tipo", "opcoes", "duracao_estendida"].includes(k))) throw new ErroDeAgendamento("A enquete só tem `opcoes` e `duracao_estendida`.");
  const opcoes = bruto.opcoes;
  if (!Array.isArray(opcoes) || opcoes.length < 2 || opcoes.length > 4) throw new ErroDeAgendamento("A enquete precisa de 2 a 4 opções.");
  const limpas = opcoes.map((o, i) => {
    const t = typeof o === "string" ? o.trim() : "";
    if (letras(t) < 1 || letras(t) > 25) throw new ErroDeAgendamento(`A opção ${i + 1} da enquete precisa ter de 1 a 25 caracteres.`);
    return t;
  });
  if (bruto.duracao_estendida !== undefined && typeof bruto.duracao_estendida !== "boolean") throw new ErroDeAgendamento("`duracao_estendida` é verdadeiro ou falso.");
  return { tipo: "enquete", opcoes: limpas, duracao_estendida: bruto.duracao_estendida === true };
}

/** Confere o pedido inteiro e devolve só os campos conhecidos, no formato certo. Lança `ErroDeAgendamento` com a frase em português. */
export function validarPedido(bruto: unknown): PedidoDePublicacao {
  if (!ehObjeto(bruto)) throw new ErroDeAgendamento("O pedido de publicação precisa ser um objeto.");
  const extra = Object.keys(bruto).filter((k) => !CAMPOS.has(k));
  if (extra.length > 0) throw new ErroDeAgendamento(`Campo desconhecido no pedido: ${extra.join(", ")}.`);
  const tipo = bruto.tipo;
  if (tipo !== "post" && tipo !== "carrossel" && tipo !== "reels" && tipo !== "story") throw new ErroDeAgendamento("`tipo` é post, carrossel, reels ou story.");

  if (!Array.isArray(bruto.itens)) throw new ErroDeAgendamento("Falta a lista `itens` (a foto ou o vídeo).");
  const itens: ItemDoPedido[] = bruto.itens.map((i, n) => {
    if (!ehObjeto(i) || Object.keys(i).some((k) => !["url", "tipo", "alt"].includes(k))) throw new ErroDeAgendamento(`O item ${n + 1} só tem \`url\`, \`tipo\` e \`alt\`.`);
    if (i.tipo !== "IMAGE" && i.tipo !== "VIDEO") throw new ErroDeAgendamento(`O item ${n + 1}: \`tipo\` é IMAGE ou VIDEO.`);
    if (i.alt !== undefined && (typeof i.alt !== "string" || letras(i.alt) > 1_000)) throw new ErroDeAgendamento(`O item ${n + 1}: o texto alternativo passa de 1.000 caracteres.`);
    if (i.alt !== undefined && (tipo === "reels" || tipo === "story")) throw new ErroDeAgendamento(`O item ${n + 1}: ${tipo === "reels" ? "Reels" : "story"} não tem texto alternativo.`);
    return { url: urlHttps(i.url, `Item ${n + 1}`), tipo: i.tipo, ...(typeof i.alt === "string" && i.alt.trim() !== "" ? { alt: i.alt } : {}) };
  });
  if (tipo === "carrossel") {
    if (itens.length < 2 || itens.length > MAXIMO_DE_ITENS_DO_CARROSSEL) throw new ErroDeAgendamento(`O carrossel tem de 2 a ${MAXIMO_DE_ITENS_DO_CARROSSEL} itens.`);
  } else if (itens.length !== 1) {
    throw new ErroDeAgendamento(`${tipo === "post" ? "O post" : tipo === "reels" ? "O Reels" : "O story"} tem um item só.`);
  }
  if (tipo === "post" && itens[0]!.tipo !== "IMAGE") throw new ErroDeAgendamento("O post do feed é uma foto; para vídeo use Reels ou carrossel.");
  if (tipo === "reels" && itens[0]!.tipo !== "VIDEO") throw new ErroDeAgendamento("O Reels é um vídeo.");

  const saida: PedidoDePublicacao = { tipo, itens };

  if (bruto.legenda !== undefined) {
    if (typeof bruto.legenda !== "string") throw new ErroDeAgendamento("A legenda precisa ser um texto.");
    if (tipo === "story") throw new ErroDeAgendamento("Story não tem legenda.");
    if (letras(bruto.legenda) > MAXIMO_DA_LEGENDA) throw new ErroDeAgendamento(`A legenda passa de ${MAXIMO_DA_LEGENDA} caracteres.`);
    if (bruto.legenda.trim() !== "") saida.legenda = bruto.legenda;
  }
  if (bruto.capa_url !== undefined || bruto.capa_ms !== undefined || bruto.mostrar_no_feed !== undefined || bruto.nome_do_audio !== undefined) {
    if (tipo !== "reels") throw new ErroDeAgendamento("Capa, áudio e \"mostrar no feed\" só valem para Reels.");
  }
  if (bruto.capa_url !== undefined && bruto.capa_ms !== undefined) throw new ErroDeAgendamento("Use a capa por endereço OU por instante do vídeo, não os dois.");
  if (bruto.capa_url !== undefined) saida.capa_url = urlHttps(bruto.capa_url, "Capa");
  if (bruto.capa_ms !== undefined) {
    if (typeof bruto.capa_ms !== "number" || !Number.isInteger(bruto.capa_ms) || bruto.capa_ms < 0 || bruto.capa_ms > 900_000) throw new ErroDeAgendamento("`capa_ms` é um número inteiro de milissegundos, de 0 a 900.000.");
    saida.capa_ms = bruto.capa_ms;
  }
  if (bruto.mostrar_no_feed !== undefined) {
    if (typeof bruto.mostrar_no_feed !== "boolean") throw new ErroDeAgendamento("`mostrar_no_feed` é verdadeiro ou falso.");
    saida.mostrar_no_feed = bruto.mostrar_no_feed;
  }
  if (bruto.nome_do_audio !== undefined) {
    if (typeof bruto.nome_do_audio !== "string" || letras(bruto.nome_do_audio) < 1 || letras(bruto.nome_do_audio) > 100) throw new ErroDeAgendamento("O nome do áudio tem de 1 a 100 caracteres.");
    saida.nome_do_audio = bruto.nome_do_audio;
  }
  if (bruto.marcacoes !== undefined) {
    if (!Array.isArray(bruto.marcacoes) || bruto.marcacoes.length > 20) throw new ErroDeAgendamento("As marcações são uma lista de até 20 pessoas.");
    if (tipo === "carrossel") throw new ErroDeAgendamento("O carrossel não tem marcações.");
    saida.marcacoes = bruto.marcacoes.map((m, n) => {
      if (!ehObjeto(m) || Object.keys(m).some((k) => !["usuario", "x", "y"].includes(k))) throw new ErroDeAgendamento(`A marcação ${n + 1} só tem \`usuario\`, \`x\` e \`y\`.`);
      if (typeof m.usuario !== "string" || !/^[A-Za-z0-9._]{1,40}$/.test(m.usuario)) throw new ErroDeAgendamento(`A marcação ${n + 1} não tem um @ válido.`);
      for (const eixo of ["x", "y"] as const) if (m[eixo] !== undefined && (typeof m[eixo] !== "number" || m[eixo] < 0 || m[eixo] > 1)) throw new ErroDeAgendamento(`A marcação ${n + 1}: \`${eixo}\` vai de 0 a 1.`);
      return { usuario: m.usuario, ...(m.x !== undefined ? { x: m.x as number } : {}), ...(m.y !== undefined ? { y: m.y as number } : {}) };
    });
  }
  if (bruto.local_id !== undefined) {
    if (typeof bruto.local_id !== "string" || !/^\d{1,30}$/.test(bruto.local_id)) throw new ErroDeAgendamento("`local_id` é o ID numérico do local.");
    if (tipo === "story") throw new ErroDeAgendamento("Story não tem local.");
    saida.local_id = bruto.local_id;
  }
  if (bruto.colaboradores !== undefined) {
    if (!Array.isArray(bruto.colaboradores) || bruto.colaboradores.length > 3 || bruto.colaboradores.some((c) => typeof c !== "string" || !/^[A-Za-z0-9._]{1,40}$/.test(c))) throw new ErroDeAgendamento("Os colaboradores são até 3 @ válidos.");
    if (tipo === "story") throw new ErroDeAgendamento("Story não tem colaboradores.");
    if (bruto.colaboradores.length > 0) saida.colaboradores = bruto.colaboradores as string[];
  }
  if (bruto.feito_com_ia !== undefined) {
    if (typeof bruto.feito_com_ia !== "boolean") throw new ErroDeAgendamento("`feito_com_ia` é verdadeiro ou falso.");
    if (tipo !== "post") throw new ErroDeAgendamento("A marca de \"feito com IA\" só vale para post de uma foto.");
    if (bruto.feito_com_ia) saida.feito_com_ia = true;
  }
  if (bruto.complemento !== undefined) saida.complemento = conferirComplemento(bruto.complemento, saida.legenda, tipo);
  return saida;
}

// ---------------------------------------------------------------------------------------------
// Os parâmetros da Graph (os mesmos do conector)

const CHAVES_DA_ENQUETE = ["option_a", "option_b", "option_c", "option_d"] as const;

function complementoParaMeta(c: Complemento | undefined): Record<string, unknown> {
  if (c === undefined) return {};
  if (c.tipo === "pergunta") return { is_comment_prompt_used: true };
  return { poll_attachment: Object.fromEntries(c.opcoes.map((o, i) => [CHAVES_DA_ENQUETE[i]!, o])), ...(c.duracao_estendida ? { is_poll_duration_extended: true } : {}) };
}

const marcacaoParaMeta = (m: Marcacao): Record<string, unknown> => ({ username: m.usuario, ...(m.x !== undefined ? { x: m.x } : {}), ...(m.y !== undefined ? { y: m.y } : {}) });

/** O corpo de `POST /<conta>/media` do container que se publica (post, Reels e story; o do carrossel é `paiDoCarrossel`). */
export function containerDoPedido(p: PedidoDePublicacao): Record<string, unknown> {
  const item = p.itens[0]!;
  if (p.tipo === "post") {
    return {
      image_url: item.url,
      ...(p.legenda ? { caption: p.legenda } : {}),
      ...(item.alt ? { alt_text: item.alt } : {}),
      ...(p.marcacoes?.length ? { user_tags: p.marcacoes.map(marcacaoParaMeta) } : {}),
      ...(p.local_id ? { location_id: p.local_id } : {}),
      ...(p.colaboradores?.length ? { collaborators: p.colaboradores } : {}),
      ...(p.feito_com_ia ? { is_ai_generated: true } : {}),
      ...complementoParaMeta(p.complemento),
    };
  }
  const video = item.tipo === "VIDEO";
  return {
    media_type: p.tipo === "reels" ? "REELS" : "STORIES",
    ...(video ? { video_url: item.url } : { image_url: item.url }),
    ...(p.tipo === "reels" ? { share_to_feed: p.mostrar_no_feed !== false } : {}),
    ...(p.legenda ? { caption: p.legenda } : {}),
    ...(p.capa_url ? { cover_url: p.capa_url } : p.capa_ms !== undefined ? { thumb_offset: p.capa_ms } : {}),
    ...(p.nome_do_audio ? { audio_name: p.nome_do_audio } : {}),
    ...(p.marcacoes?.length ? { user_tags: p.marcacoes.map(marcacaoParaMeta) } : {}),
    ...(p.local_id ? { location_id: p.local_id } : {}),
    ...(p.colaboradores?.length ? { collaborators: p.colaboradores } : {}),
    ...complementoParaMeta(p.complemento),
  };
}

/** O corpo do filho `n` de um carrossel. */
export function filhoDoCarrossel(item: ItemDoPedido): Record<string, unknown> {
  return {
    ...(item.tipo === "VIDEO" ? { media_type: "VIDEO", video_url: item.url } : { image_url: item.url }),
    is_carousel_item: true,
    ...(item.alt ? { alt_text: item.alt } : {}),
  };
}

/** O corpo do container pai do carrossel, com os filhos já prontos. O complemento vai aqui, nunca nos filhos. */
export function paiDoCarrossel(p: PedidoDePublicacao, filhos: readonly string[]): Record<string, unknown> {
  return {
    media_type: "CAROUSEL",
    children: filhos,
    ...(p.legenda ? { caption: p.legenda } : {}),
    ...(p.local_id ? { location_id: p.local_id } : {}),
    ...(p.colaboradores?.length ? { collaborators: p.colaboradores } : {}),
    ...complementoParaMeta(p.complemento),
  };
}

// ---------------------------------------------------------------------------------------------
// Erros de processamento do container, pela tabela oficial de erros do Instagram (traduzidos pelo número, nunca pelo texto)

const FRASES_DE_PROCESSAMENTO: Record<number, string> = {
  2207003: "a Meta demorou demais para baixar a mídia",
  2207004: "a imagem é grande demais (máximo 8 MB)",
  2207005: "o formato da mídia não é aceito",
  2207006: "a Meta não achou a mídia (permissão ou token vencido)",
  2207009: "a proporção da imagem não é aceita (entre 4:5 e 1,91:1)",
  2207010: "a legenda é longa demais",
  2207020: "o container expirou",
  2207026: "o formato do vídeo não é aceito (use MOV ou MP4)",
  2207032: "a Meta falhou ao criar a mídia",
  2207040: "mais de 20 marcações @ na mídia",
  2207042: "limite de publicação atingido",
  2207050: "a conta do Instagram está restrita ou inativa",
  2207051: "a Meta suspeitou de spam e restringiu a ação",
  2207052: "a Meta não conseguiu baixar a mídia do endereço (confira se ele é público)",
  2207053: "erro desconhecido no upload do vídeo",
  2207057: "o instante da capa está fora da duração do vídeo",
};

/** Traduz o `status_code` e o `status` de um container que falhou. */
export function traduzirStatusDoContainer(statusCode: string, status: unknown): string {
  if (statusCode === "EXPIRED") return "O container expirou antes de ser publicado.";
  const texto = typeof status === "number" ? String(status) : typeof status === "string" ? status : status !== null && typeof status === "object" ? JSON.stringify(status) : "";
  const sub = /\b(22070\d\d)\b/.exec(texto)?.[1];
  const motivo = sub === undefined ? undefined : FRASES_DE_PROCESSAMENTO[Number(sub)];
  return `A Meta não conseguiu processar a mídia (${statusCode}${motivo ? `: ${motivo}` : ""}).`;
}
