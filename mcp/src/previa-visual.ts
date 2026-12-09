// 0.10.0: a prévia visual. Quando uma mensagem ou publicação tem mídia (cartão de DM, carrossel de DM, post, carrossel, Reels e story),
// o conector sobe uma página local que desenha como chega no Instagram: a imagem, o título, o
// subtítulo, os botões (o carrossel desliza para o lado), a legenda do post, a conta e o cliente no topo.
//
// É só leitura: nenhum botão de enviar (quem aprova é o formulário). Mesma segurança da página de contas: 127.0.0.1, código aleatório no
// caminho, conferência do `Host`, sem script nenhum (nem de fora), `no-store`. Fecha quando o formulário volta (aceito, recusado ou fechado)
// ou 10 minutos depois de aberta.
//
// 0.10.2: o conector NUNCA abre o navegador do sistema. `ig_previa` sobe a página e devolve o endereço; o Claude a abre no navegador do app.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Enfeites } from "./botoes-e-cartao.ts";
import type { Contexto } from "./contexto.ts";
import { nomeDaConta } from "./ferramentas/comum.ts";
import { log } from "./log.ts";
import { esc, TEMPO_DA_PAGINA_MS } from "./pagina-de-contas.ts";
import type { Pedidos } from "./confirmacao.ts";
import type { Executor } from "./sistema.ts";
import { ehJpeg, ehPng, LIMITES } from "./validacao-midia.ts";

// ---- o que a prévia desenha ----

export interface BotaoVisual {
  titulo: string;
  url: string;
}

export interface ItemVisual {
  /** A imagem: um endereço https, ou o arquivo do computador (a página o serve dali, só para este item). */
  imagem?: { url?: string; arquivo?: string };
  /** Vídeo (a prévia não toca: mostra o nome e a duração). */
  video?: { nome: string; segundos?: number };
  titulo?: string;
  subtitulo?: string;
  /** O que abre ao tocar no cartão. */
  link?: string;
  botoes?: BotaoVisual[];
}

export interface PreviaVisual {
  tipo: "cartao" | "post" | "carrossel" | "reels" | "story";
  conta: string;
  /** O nome do cliente, quando o dono deu um. */
  cliente?: string;
  /** DM e privado: para quem vai (`@fulano`). */
  para?: string;
  legenda?: string;
  /** 0.10.0, agendamento: quando sai, já escrito para o dono ("qui 11/12 às 19:00 (São Paulo)"). */
  quando?: string;
  itens: ItemVisual[];
}

// ---- o HTML ----

const ESTILO = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#fafafa;color:#262626;font:15px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:860px;margin:0 auto;padding:20px 16px 40px}
.topo{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 10px;margin:0 0 4px}
.selo{font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#fff;background:#262626;border-radius:6px;padding:2px 8px}
.conta{font-size:18px;font-weight:700}
.cliente{color:#737373}
.para{color:#737373}
.nota{margin:0 0 18px;color:#737373;font-size:13px}
.faixa{display:flex;gap:12px;overflow-x:auto;scroll-snap-type:x mandatory;padding:2px 2px 10px;-webkit-overflow-scrolling:touch}
.faixa>*{scroll-snap-align:start;flex:0 0 auto}
.dm{background:#fff;border:1px solid #dbdbdb;border-radius:22px;padding:16px 14px 6px}
.dm h2{margin:0 0 12px;font-size:13px;font-weight:600;color:#737373;text-align:center}
.cartao-dm{width:256px;background:#efefef;border-radius:18px;overflow:hidden;display:flex;flex-direction:column}
.cartao-dm .foto{aspect-ratio:1.91/1;background:#dbdbdb;display:block;width:100%;object-fit:cover}
.cartao-dm .sem-foto{aspect-ratio:1.91/1;display:flex;align-items:center;justify-content:center;background:#e4e4e4;color:#8e8e8e;font-size:13px}
.cartao-dm .texto{padding:10px 14px 4px}
.cartao-dm .titulo{font-weight:700;font-size:15px}
.cartao-dm .sub{color:#555;font-size:14px;margin-top:2px}
.botao{margin:8px 12px 0;text-align:center;background:#fff;border:1px solid #dbdbdb;border-radius:12px;padding:8px 10px;font-weight:600;color:#0095f6}
.url{display:block;margin:2px 12px 0;color:#8e8e8e;font-size:11px;word-break:break-all;text-align:center}
.cartao-dm .fim{height:12px}
.ao-tocar{margin:8px 14px 0;color:#8e8e8e;font-size:11px;word-break:break-all}
.post{width:100%;max-width:470px;margin:0 auto;background:#fff;border:1px solid #dbdbdb;border-radius:4px}
.post .cab{display:flex;align-items:center;gap:10px;padding:10px 12px}
.avatar{width:32px;height:32px;border-radius:50%;background:linear-gradient(45deg,#f9ce34,#ee2a7b,#6228d7);color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center;font-size:14px;text-transform:uppercase}
.post .nome{font-weight:600;font-size:14px}
.post .quadro{position:relative}
.post .faixa{gap:0;padding:0}
.post .slide{width:468px;max-width:100%;background:#000;position:relative}
.post .slide img{display:block;width:100%;max-height:585px;object-fit:cover}
.post .contagem{position:absolute;top:10px;right:10px;background:rgba(26,26,26,.75);color:#fff;font-size:12px;border-radius:12px;padding:2px 9px}
.video{aspect-ratio:4/5;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;background:#1c1c1c;color:#fff;text-align:center;padding:12px}
.video b{font-size:34px;line-height:1}
.video span{font-size:13px;opacity:.85;word-break:break-all}
.pontos{display:flex;justify-content:center;gap:4px;padding:10px 0 2px}
.post .legenda{padding:8px 12px 14px;font-size:14px;white-space:pre-wrap;word-break:break-word}
.post .legenda strong{font-weight:600}
.post details{margin-top:4px;color:#737373;font-size:13px}
.post summary{cursor:pointer}
.sem-legenda{color:#8e8e8e;padding:8px 12px 14px;font-size:14px}
.vertical{width:300px;aspect-ratio:9/16;margin:0 auto;border-radius:14px;overflow:hidden;background:#111;position:relative;color:#fff}
.vertical img,.vertical .video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;aspect-ratio:auto}
.vertical .sombra{position:absolute;left:0;right:0;top:0;height:90px;background:linear-gradient(rgba(0,0,0,.55),transparent)}
.vertical .rodape{position:absolute;left:0;right:0;bottom:0;padding:50px 14px 14px;background:linear-gradient(transparent,rgba(0,0,0,.65));font-size:13px;white-space:pre-wrap;word-break:break-word}
.vertical .quem{position:absolute;top:22px;left:14px;display:flex;align-items:center;gap:8px;font-weight:600;font-size:14px}
.vertical .quem .avatar{width:28px;height:28px;font-size:12px}
.vertical .barra{position:absolute;top:8px;left:10px;right:10px;height:3px;border-radius:2px;background:rgba(255,255,255,.35)}
.vertical .barra i{display:block;height:100%;width:45%;border-radius:2px;background:#fff}
.vertical .tag{position:absolute;top:22px;right:14px;font-size:12px;font-weight:600;background:rgba(0,0,0,.45);border-radius:10px;padding:2px 9px}
html{scroll-behavior:smooth}
.seta{position:absolute;top:50%;transform:translateY(-50%);width:32px;height:32px;border-radius:50%;background:rgba(255,255,255,.92);color:#262626;font-size:22px;line-height:30px;text-align:center;text-decoration:none;box-shadow:0 1px 4px rgba(0,0,0,.35);z-index:2}
.seta:hover{background:#fff}
.seta.esq{left:8px}
.seta.dir{right:8px}
.pontos a{width:7px;height:7px;border-radius:50%;background:#c7c7c7;display:block}
.pontos a:hover{background:#0095f6}
.cartao-dm{position:relative}
.dm .faixa{scroll-padding:0 2px}
`;

const textoCurto = (texto: string, max: number): string => {
  const l = [...texto];
  return l.length > max ? `${l.slice(0, max).join("").trimEnd()}…` : texto;
};

/** Só endereços https viram `src` de imagem (o resto some: nunca `javascript:` nem `data:`). */
const srcSeguro = (url: string | undefined): string | null => (typeof url === "string" && /^https:\/\//i.test(url) ? url : null);

const segundos = (s: number | undefined): string => (s === undefined ? "" : ` · ${Math.round(s)} s`);

/** `srcDaImagem(i)` diz de onde o navegador carrega a imagem do item `i` (ou null, se o item não tem imagem). */
export function htmlDaPrevia(v: PreviaVisual, srcDaImagem: (i: number) => string | null): string {
  const inicial = esc((v.conta.replace(/^@/, "")[0] ?? "?").toUpperCase());
  const nome = esc(v.conta);
  const cabeca = `<header class="topo"><span class="selo">Prévia</span><span class="conta">${nome}</span>${v.cliente ? `<span class="cliente">· ${esc(v.cliente)}</span>` : ""}${v.para ? `<span class="para">→ ${esc(v.para)}</span>` : ""}${v.quando ? `<span class="para">· sai ${esc(v.quando)}</span>` : ""}</header>
<p class="nota">Assim chega no Instagram${v.quando ? `, na hora marcada` : ""}. Aqui você só confere: quem aprova é o formulário.</p>`;

  const legendaDoPost = (): string => {
    const legenda = v.legenda?.trim();
    if (!legenda) return `<div class="sem-legenda">Sem legenda</div>`;
    const curta = textoCurto(legenda.replace(/\s+/g, " "), 125);
    const inteira = [...legenda.replace(/\s+/g, " ")].length > 125;
    return `<div class="legenda"><strong>${nome.replace(/^@/, "")}</strong> ${esc(curta)}${inteira ? `<details><summary>ver legenda inteira</summary>${esc(legenda)}</details>` : ""}</div>`;
  };

  let corpo: string;
  if (v.tipo === "cartao") {
    const cartoes = v.itens.map((e, i) => {
      const src = srcDaImagem(i);
      const foto = src ? `<img class="foto" src="${esc(src)}" alt="">` : `<div class="sem-foto">sem imagem</div>`;
      const botoes = (e.botoes ?? []).map((b) => `<div class="botao">${esc(b.titulo)}</div><span class="url">${esc(b.url)}</span>`).join("");
      const setas = v.itens.length > 1 ? `${i > 0 ? `<a class="seta esq" href="#c${i}" aria-label="Cartão anterior">&#8249;</a>` : ""}${i < v.itens.length - 1 ? `<a class="seta dir" href="#c${i + 2}" aria-label="Próximo cartão">&#8250;</a>` : ""}` : "";
      return `<article class="cartao-dm" id="c${i + 1}">${setas}${foto}<div class="texto"><div class="titulo">${esc(e.titulo ?? "")}</div>${e.subtitulo ? `<div class="sub">${esc(e.subtitulo)}</div>` : ""}</div>${e.link ? `<div class="ao-tocar">Ao tocar: ${esc(e.link)}</div>` : ""}${botoes}<div class="fim"></div></article>`;
    });
    corpo = `<section class="dm"><h2>Mensagem direta${v.itens.length > 1 ? ` · ${v.itens.length} cartões: use as setas ou deslize` : ""}</h2><div class="faixa">${cartoes.join("")}</div></section>`;
  } else if (v.tipo === "reels" || v.tipo === "story") {
    const e = v.itens[0] ?? {};
    const src = srcDaImagem(0);
    const midia = src ? `<img src="${esc(src)}" alt="">` : e.video ? `<div class="video"><b>&#9654;</b><span>${esc(e.video.nome)}${esc(segundos(e.video.segundos))}</span></div>` : `<div class="video"><span>sem imagem</span></div>`;
    const legenda = v.tipo === "reels" && v.legenda?.trim() ? `<div class="rodape">${esc(textoCurto(v.legenda.trim(), 125))}</div>` : "";
    corpo = `<section class="vertical">${midia}<div class="sombra"></div>${v.tipo === "story" ? `<div class="barra"><i></i></div>` : ""}<div class="quem"><span class="avatar">${inicial}</span>${nome}</div><div class="tag">${v.tipo === "story" ? "Story" : "Reels"}</div>${legenda}</section>`;
  } else {
    const total = v.itens.length;
    const slides = v.itens.map((e, i) => {
      const src = srcDaImagem(i);
      const midia = src ? `<img src="${esc(src)}" alt="">` : e.video ? `<div class="video"><b>&#9654;</b><span>${esc(e.video.nome)}${esc(segundos(e.video.segundos))}</span></div>` : `<div class="video"><span>sem imagem</span></div>`;
      const setas = total > 1 ? `${i > 0 ? `<a class="seta esq" href="#s${i}" aria-label="Anterior">&#8249;</a>` : ""}${i < total - 1 ? `<a class="seta dir" href="#s${i + 2}" aria-label="Próximo">&#8250;</a>` : ""}` : "";
      return `<div class="slide" id="s${i + 1}">${midia}${setas}${total > 1 ? `<div class="contagem">${i + 1}/${total}</div>` : ""}</div>`;
    });
    const pontos = total > 1 ? `<div class="pontos">${v.itens.map((_, i) => `<a href="#s${i + 1}" aria-label="Item ${i + 1}"></a>`).join("")}</div>` : "";
    corpo = `<section class="post"><div class="cab"><span class="avatar">${inicial}</span><span class="nome">${nome.replace(/^@/, "")}</span></div><div class="quadro"><div class="faixa">${slides.join("")}</div></div>${pontos}${legendaDoPost()}</section>`;
  }
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Prévia · ${nome}</title>
<style>${ESTILO}</style>
</head>
<body>
<main>
${cabeca}
${corpo}
</main>
</body>
</html>
`;
}

// ---- o servidor local ----

export class PaginaDePrevia {
  readonly url: string;
  readonly #codigo: string;
  readonly #visual: PreviaVisual;
  readonly #servidor: Server;
  readonly #porta: number;
  readonly #agendar: (fazer: () => void, ms: number) => () => void;
  #cancelarRelogio: (() => void) | null = null;
  #fechada = false;
  #aoFechar: Array<() => void> = [];

  private constructor(visual: PreviaVisual, codigo: string, servidor: Server, porta: number, agendar: (fazer: () => void, ms: number) => () => void) {
    this.#visual = visual;
    this.#codigo = codigo;
    this.#servidor = servidor;
    this.#porta = porta;
    this.#agendar = agendar;
    this.url = `http://127.0.0.1:${porta}/${codigo}/`;
  }

  get aberta(): boolean {
    return !this.#fechada;
  }

  /** Sobe o servidor em 127.0.0.1, porta aleatória livre. Fecha sozinho em 10 minutos. */
  static async iniciar(visual: PreviaVisual, agendar?: (fazer: () => void, ms: number) => () => void): Promise<PaginaDePrevia> {
    const codigo = randomBytes(32).toString("base64url");
    let pagina: PaginaDePrevia | null = null;
    const servidor = createServer((req, res) => {
      if (!pagina) {
        res.writeHead(503).end();
        return;
      }
      void pagina.#tratar(req, res);
    });
    await new Promise<void>((pronto, falhou) => {
      servidor.once("error", falhou);
      servidor.listen(0, "127.0.0.1", () => pronto());
    });
    servidor.unref();
    const { port } = servidor.address() as AddressInfo;
    const relogio =
      agendar ??
      ((fazer: () => void, ms: number) => {
        const t = setTimeout(fazer, ms);
        t.unref();
        return () => clearTimeout(t);
      });
    pagina = new PaginaDePrevia(visual, codigo, servidor, port, relogio);
    pagina.#cancelarRelogio = relogio(() => pagina!.fechar("tempo"), TEMPO_DA_PAGINA_MS);
    log(`[instagram-mcp] prévia aberta na porta ${port}.`);
    return pagina;
  }

  /** Avisa quando a página fechar (o gerenciador solta o pedido dela). */
  aoFechar(fazer: () => void): void {
    if (this.#fechada) fazer();
    else this.#aoFechar.push(fazer);
  }

  fechar(motivo: "formulario" | "tempo" | "teste" = "formulario"): void {
    if (this.#fechada) return;
    this.#fechada = true;
    this.#cancelarRelogio?.();
    this.#cancelarRelogio = null;
    this.#servidor.close();
    this.#servidor.closeAllConnections();
    log(`[instagram-mcp] prévia fechada (${motivo === "tempo" ? "10 minutos" : motivo === "formulario" ? "o formulário voltou" : "encerrada"}).`);
    for (const f of this.#aoFechar.splice(0)) f();
  }

  // ---- HTTP ----

  #cabecalhos(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      // Sem script nenhum. Imagens: as da própria página (arquivos do computador, servidos por ela) e as de endereço https do cartão.
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      ...extra,
    };
  }

  #recusar(res: ServerResponse, status: number, texto: string): void {
    res.writeHead(status, this.#cabecalhos({ "content-type": "text/plain; charset=utf-8", connection: "close" }));
    res.end(texto);
  }

  async #tratar(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const remoto = req.socket.remoteAddress ?? "";
      if (remoto !== "127.0.0.1" && remoto !== "::ffff:127.0.0.1") return this.#recusar(res, 403, "Recusado.");
      if (req.headers.host !== `127.0.0.1:${this.#porta}`) return this.#recusar(res, 403, "Recusado.");
      if (req.method !== "GET") return this.#recusar(res, 405, "Só leitura.");
      const partes = new URL(req.url ?? "/", `http://127.0.0.1:${this.#porta}`).pathname.split("/");
      // ["", codigo, resto...]
      if (partes.length < 2 || partes[0] !== "" || !this.#codigoConfere(partes[1] ?? "")) return this.#recusar(res, 404, "Não encontrado.");
      if (partes.length === 2) {
        res.writeHead(302, this.#cabecalhos({ location: `/${this.#codigo}/`, "content-type": "text/plain; charset=utf-8" }));
        res.end();
        return;
      }
      const resto = partes.slice(2).join("/");
      if (resto === "") {
        res.writeHead(200, this.#cabecalhos());
        res.end(htmlDaPrevia(this.#visual, (i) => this.#srcDaImagem(i)));
        return;
      }
      const m = /^imagem\/(\d{1,3})$/.exec(resto);
      const arquivo = m ? this.#visual.itens[Number(m[1])]?.imagem?.arquivo : undefined;
      if (!arquivo) return this.#recusar(res, 404, "Não encontrado.");
      const s = await stat(arquivo).catch(() => null);
      if (!s?.isFile() || s.size > LIMITES.imagemBytes) return this.#recusar(res, 404, "Não encontrado.");
      const bytes = await readFile(arquivo);
      const tipo = ehJpeg(bytes) ? "image/jpeg" : ehPng(bytes) ? "image/png" : null;
      if (!tipo) return this.#recusar(res, 404, "Não encontrado.");
      res.writeHead(200, this.#cabecalhos({ "content-type": tipo }));
      res.end(bytes);
    } catch (erro) {
      log(`[instagram-mcp] prévia: ${erro instanceof Error ? erro.message : String(erro)}`);
      if (!res.headersSent) this.#recusar(res, 500, "Algo deu errado.");
      else res.end();
    }
  }

  #srcDaImagem(i: number): string | null {
    const imagem = this.#visual.itens[i]?.imagem;
    if (!imagem) return null;
    // O arquivo do computador vale mais que o endereço: é o que o dono escolheu, e abre sem depender de rede.
    if (imagem.arquivo) return `imagem/${i}`;
    return srcSeguro(imagem.url);
  }

  #codigoConfere(recebido: string): boolean {
    const a = Buffer.from(recebido);
    const b = Buffer.from(this.#codigo);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

// ---- abrir junto do formulário e fechar quando ele volta ----

/** O que a prévia precisa de quem a sobe (o Contexto da conta serve). */
export interface DependenciasDaPrevia {
  pedidos: Pedidos;
  agendar?: ((fazer: () => void, ms: number) => () => void) | undefined;
}

const abertas = new WeakMap<Pedidos, Map<string, PaginaDePrevia>>();

/** Sobe a página (só em 127.0.0.1) e devolve o endereço. Nunca abre navegador: quem abre é o Claude, no navegador do app. */
export async function subirPrevia(dep: DependenciasDaPrevia, visual: PreviaVisual): Promise<PaginaDePrevia> {
  return PaginaDePrevia.iniciar(visual, dep.agendar);
}

/** Liga a página ao pedido do formulário: quando o formulário voltar, `fecharPreviaDoPedido` a fecha. */
export function guardarPrevia(dep: DependenciasDaPrevia, pedidoId: string, pagina: PaginaDePrevia): void {
  let mapa = abertas.get(dep.pedidos);
  if (!mapa) abertas.set(dep.pedidos, (mapa = new Map()));
  mapa.set(pedidoId, pagina);
  pagina.aoFechar(() => {
    if (mapa!.get(pedidoId) === pagina) mapa!.delete(pedidoId);
  });
}

/** O formulário voltou (aceito, recusado ou fechado): a prévia fecha. */
export function fecharPreviaDoPedido(dep: { pedidos: Pedidos }, pedidoId: string | undefined): void {
  if (!pedidoId) return;
  abertas.get(dep.pedidos)?.get(pedidoId)?.fechar("formulario");
}

/** A prévia do cartão de DM (e do carrossel de DM): cada elemento com a imagem (do arquivo do computador, se veio de lá), título, subtítulo, link e botões. */
export function visualDoCartao(ctx: Contexto, enfeites: Enfeites, para: string | undefined): PreviaVisual | undefined {
  const cartao = enfeites.cartao;
  if (!cartao) return undefined;
  const cliente = clienteDoContexto(ctx);
  return {
    tipo: "cartao",
    conta: nomeDaConta(ctx),
    ...(cliente ? { cliente } : {}),
    ...(para ? { para: `DM para ${para}` } : {}),
    itens: cartao.map((e, i) => {
      const arquivo = enfeites.arquivosDasImagens?.[i];
      return {
        titulo: e.titulo,
        ...(e.subtitulo !== undefined ? { subtitulo: e.subtitulo } : {}),
        ...(e.imagem !== undefined ? { imagem: { url: e.imagem, ...(arquivo ? { arquivo } : {}) } } : {}),
        ...(e.link !== undefined ? { link: e.link } : {}),
        ...(e.botoes ? { botoes: e.botoes.map((b) => ({ titulo: b.titulo, url: b.url })) } : {}),
      };
    }),
  };
}

/** O nome do cliente da conta do Contexto, quando o dono deu um. */
export function clienteDoContexto(ctx: Contexto): string | undefined {
  const c = ctx.contas.contas.find((x) => x.id === ctx.config.contaId);
  return (c ? ctx.contas.clienteDaConta(c) : null) ?? undefined;
}
