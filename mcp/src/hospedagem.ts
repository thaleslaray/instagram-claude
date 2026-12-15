// Hospedagem de foto do computador no Uploadcare. A Meta só baixa foto de um endereço público: a foto sobe para o
// Uploadcare (sem guardar; some sozinha em 24 h) e a Meta recebe o endereço do CDN. Na publicação de agora, vale só para foto: vídeo
// e mídia de DM sobem direto para a Meta (graph.ts). A chave pública do Uploadcare não é segredo.
// 0.10.0 (agendamento): o Worker publica depois, a partir do endereço, e o Uploadcare apaga em 24 h o que não foi guardado. Para
// agendar, o arquivo sobe com UPLOADCARE_STORE=1 (`armazenar`: fica permanente) e, como o Worker só enxerga endereços, o vídeo do
// computador também sobe por aqui (`aceitaVideo`, até 100 MB, o teto do upload direto do Uploadcare). A API aceita
// UPLOADCARE_STORE=1 só com a chave pública (documentação do Upload API); apagar depois exigiria a chave secreta, que não é usada.
//
// Fatos provados na API (ficha 18): `POST https://upload.uploadcare.com/base/` em multipart com UPLOADCARE_PUB_KEY,
// UPLOADCARE_STORE=0 e file devolve `{ file: <uuid> }`. O endereço público é `https://<prefixo>.ucarecd.net/<uuid>/<nome>`,
// com <prefixo> = 10 primeiros caracteres do SHA-256 da chave pública, escrito em base 36.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ehExtensao, ehPlugin, ErroConfig, lerCampo } from "./config.ts";
import { limpar } from "./segredos.ts";
import { ehJpeg, ehPng, LIMITES, tipoDeVideo } from "./validacao-midia.ts";

export const BASE_DO_UPLOAD_PADRAO = "https://upload.uploadcare.com";

const FRASE_BASE =
  "Vídeo do computador e mídia por endereço https funcionam sem ela.";
const FRASE_DA_CAPA = " Para a capa do Reels, `capa_ms` (um instante do vídeo) dispensa a chave.";

export const MENSAGEM_SEM_UPLOADCARE = `Para publicar foto do computador, defina IG_UPLOADCARE_PUBLIC_KEY (a chave pública do Uploadcare) na configuração do MCP. ${FRASE_BASE}`;
export const MENSAGEM_SEM_UPLOADCARE_NA_EXTENSAO = `Para publicar foto do computador, abra as configurações da extensão Instagram no Claude Desktop e cole a chave pública do Uploadcare (etapa 10). ${FRASE_BASE}`;

export const MENSAGEM_SEM_UPLOADCARE_NO_PLUGIN = `Para publicar foto do computador, preencha a chave pública do Uploadcare nas opções do plugin instagram (/plugin, aba Installed, instagram, Configure options) e abra uma sessão nova na aba Code. ${FRASE_BASE}`;

/** A frase de "sem a chave do Uploadcare" que serve à instalação (extensão, plugin ou terminal). `capaDeReels` lembra do `capa_ms`. */
export const mensagemSemUploadcare = (capaDeReels = false): string =>
  (ehExtensao() ? MENSAGEM_SEM_UPLOADCARE_NA_EXTENSAO : ehPlugin() ? MENSAGEM_SEM_UPLOADCARE_NO_PLUGIN : MENSAGEM_SEM_UPLOADCARE) + (capaDeReels ? FRASE_DA_CAPA : "");

export class ErroUploadcareNaoConfigurado extends Error {
  override name = "ErroUploadcareNaoConfigurado";
  constructor(mensagem = mensagemSemUploadcare()) {
    super(mensagem);
  }
}

export class ErroUploadcare extends Error {
  override name = "ErroUploadcare";
}

/** O teto do upload direto do Uploadcare (acima disso seria preciso o upload em partes). */
export const LIMITE_DO_VIDEO_HOSPEDADO_BYTES = 100 * 1024 * 1024;

export interface OpcoesDeEnvio {
  /** O cartão de DM aceita PNG, e o PNG sobe como está, sem converter. */
  aceitaPng?: boolean;
  /** Agendamento: o vídeo MP4 ou MOV também sobe (até 100 MB). */
  aceitaVideo?: boolean;
  /** Agendamento: guarda o arquivo para sempre (UPLOADCARE_STORE=1) em vez de apagar em 24 h. */
  armazenar?: boolean;
}

export interface Hospedagem {
  /** Sobe o arquivo local e devolve o endereço público que a Meta vai baixar. Só JPEG, a não ser que as opções digam outra coisa. */
  enviar(caminho: string, opcoes?: OpcoesDeEnvio): Promise<{ url: string }>;
}

/** Prefixo do CDN da conta: 10 primeiros caracteres do SHA-256 da chave pública, em base 36. */
export function prefixoDoCdn(chavePublica: string): string {
  const hex = createHash("sha256").update(chavePublica).digest("hex");
  return BigInt(`0x${hex}`).toString(36).slice(0, 10);
}

export interface OpcoesUploadcare {
  /** Chave pública do Uploadcare. */
  chave: string;
  /** Base do upload. Só os testes trocam, e só por 127.0.0.1 ou localhost. */
  uploadBase?: string;
  /** Base do CDN. Só os testes trocam, e só por 127.0.0.1 ou localhost. */
  cdnBase?: string;
  /** Troca o fetch (padrão: o global, lido a cada uso). */
  fetch?: typeof fetch;
}

const TEMPO_LIMITE_MS = 120_000;

function baseTrocada(nome: string, valor: string): string {
  const base = valor.trim().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new ErroConfig(`${nome} inválida: use http://127.0.0.1:<porta> (só nos testes).`);
  }
  if (url.protocol !== "http:" || (url.hostname !== "127.0.0.1" && url.hostname !== "localhost")) {
    throw new ErroConfig(`${nome} só vale nos testes, com http://127.0.0.1:<porta> ou http://localhost:<porta>.`);
  }
  return base;
}

export function criarHospedagemUploadcare(opcoes: OpcoesUploadcare): Hospedagem {
  const { chave } = opcoes;
  const uploadBase = opcoes.uploadBase === undefined ? BASE_DO_UPLOAD_PADRAO : baseTrocada("Base do upload", opcoes.uploadBase);
  const cdnBase = opcoes.cdnBase === undefined ? `https://${prefixoDoCdn(chave)}.ucarecd.net` : baseTrocada("Base do CDN", opcoes.cdnBase);

  async function enviar(caminho: string, opcoesDoEnvio: OpcoesDeEnvio = {}): Promise<{ url: string }> {
    const bytes = await readFile(caminho);
    const png = opcoesDoEnvio.aceitaPng === true && ehPng(bytes);
    const video = opcoesDoEnvio.aceitaVideo === true && !ehJpeg(bytes) && !png ? tipoDeVideo(bytes) : null;
    if (!ehJpeg(bytes) && !png && video === null) {
      const aceita = opcoesDoEnvio.aceitaVideo ? "foto JPEG ou vídeo MP4 ou MOV" : opcoesDoEnvio.aceitaPng ? "foto JPEG ou PNG" : "foto JPEG";
      throw new ErroUploadcare(`Só ${aceita} sobe para o Uploadcare. Nada foi enviado.`);
    }
    if (video === null && bytes.length > LIMITES.imagemBytes) throw new ErroUploadcare("A foto passa de 8 MB. Nada foi enviado.");
    if (video !== null && bytes.length > LIMITE_DO_VIDEO_HOSPEDADO_BYTES) throw new ErroUploadcare("O vídeo passa de 100 MB, o máximo que o Uploadcare recebe de uma vez. Nada foi enviado.");

    const form = new FormData();
    form.set("UPLOADCARE_PUB_KEY", chave);
    form.set("UPLOADCARE_STORE", opcoesDoEnvio.armazenar === true ? "1" : "0");
    const nome = video !== null ? (video === "MOV" ? "video.mov" : "video.mp4") : png ? "foto.png" : "foto.jpg";
    const tipo = video !== null ? (video === "MOV" ? "video/quicktime" : "video/mp4") : png ? "image/png" : "image/jpeg";
    form.set("file", new Blob([new Uint8Array(bytes)], { type: tipo }), nome);

    const usarFetch = opcoes.fetch ?? globalThis.fetch;
    let resposta: Response;
    try {
      resposta = await usarFetch(`${uploadBase}/base/`, { method: "POST", body: form, signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
    } catch (erro) {
      throw new ErroUploadcare(limpar(`Não consegui falar com o Uploadcare: ${erro instanceof Error ? erro.message : String(erro)}. Nada foi publicado.`));
    }
    let uuid: unknown;
    try {
      uuid = ((await resposta.json()) as { file?: unknown }).file;
    } catch {
      uuid = undefined;
    }
    if (!resposta.ok) {
      throw new ErroUploadcare(`O Uploadcare recusou ${video !== null ? "o vídeo" : "a foto"} (HTTP ${resposta.status}). Nada foi publicado; tente de novo e confira a chave pública.`);
    }
    if (typeof uuid !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(uuid)) {
      throw new ErroUploadcare("O Uploadcare respondeu sem o identificador da foto. Nada foi publicado; tente de novo.");
    }
    return { url: `${cdnBase}/${uuid}/${nome}` };
  }

  return { enviar };
}

/** A hospedagem da instalação: null quando a chave pública do Uploadcare não foi configurada (ela é opcional). */
export function criarHospedagemDoAmbiente(env: Record<string, string | undefined> = process.env): Hospedagem | null {
  const chave = lerCampo(env, "IG_UPLOADCARE_PUBLIC_KEY");
  return chave === "" ? null : criarHospedagemUploadcare({ chave });
}

/**
 * Recusa, com a frase da instalação, quando não dá para hospedar foto do computador porque falta a chave do Uploadcare.
 * Uma função só, para as quatro publicações recusarem igual e ANTES da prévia.
 */
export function exigirHospedagem(hospedagem: Hospedagem | null, capaDeReels = false): asserts hospedagem is Hospedagem {
  if (!hospedagem) throw new ErroUploadcareNaoConfigurado(mensagemSemUploadcare(capaDeReels));
}
