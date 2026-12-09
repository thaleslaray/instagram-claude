// 0.10.0: a página local para adicionar e remover contas do Instagram.
//
// A especificação MCP proíbe pedir credencial por formulário do cliente, e a extensão não consegue mudar o próprio campo. Por isso o token
// de uma conta nova entra por uma página no navegador, aberta só quando o dono pede (`ig_gerenciar_contas`): ele cola o token nela e o
// token nunca passa pelo chat nem pelo modelo.
//
// O servidor HTTP é de curta vida: sobe em 127.0.0.1, porta aleatória, e responde só em `/<codigo>/` (32 bytes aleatórios em base64url).
// Desliga no "Concluir" ou 10 minutos depois da última ação. Só aceita conexão de 127.0.0.1, confere o `Host` (DNS rebinding) e a `Origin`
// dos POST, e nunca devolve, registra ou guarda em arquivo de texto um token: a tela e os logs dizem "token 3".
// Sem JavaScript: formulários comuns, CSP sem script. O token verificado fica só na memória deste processo até o "Adicionar".

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { separarTokens } from "./cofre.ts";
import { descobrirContas, type ContaDoRegistro, type TokenDoRegistro } from "./contas.ts";
import type { Contexto } from "./contexto.ts";
import { log } from "./log.ts";
import { limpar } from "./segredos.ts";
import { reenviarTokensDaPagina } from "./regras.ts";
import { gravarCliente, subirContasVersao } from "./sincronia.ts";
import { lerListaDeTokens, refDoToken } from "./tokens-extras.ts";

/** A página fecha sozinha depois de tanto tempo sem ação. */
export const TEMPO_DA_PAGINA_MS = 10 * 60 * 1000;
const LIMITE_DO_CORPO = 16 * 1024;

const nomeDaConta = (c: { id: string; conta: { arroba: string | null } }): string => (c.conta.arroba ? `@${c.conta.arroba}` : c.id);
const nomeDoTokenNaTela = (t: TokenDoRegistro): string => `token ${t.posicao}${t.usuario ? ` (${t.usuario})` : ""}`;
/** O nome de cliente digitado: sem espaço sobrando nem caractere de controle, até 60 letras. */
const limparNome = (texto: string): string => texto.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
const plural = (n: number, um: string, varios: string): string => `${n} ${n === 1 ? um : varios}`;
function juntar(nomes: string[]): string {
  return nomes.length > 1 ? `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}` : (nomes[0] ?? "nenhuma");
}

export const esc = (texto: string): string => texto.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

interface Aviso {
  tipo: "ok" | "erro" | "info";
  texto: string;
}

interface Verificado {
  id: string;
  token: string;
  /** O nome de cliente que o dono digitou (pode ser vazio). */
  nome: string;
  /** As contas que o token alcança, com a marca de quais já estão conectadas. */
  contas: Array<{ id: string; arroba: string | null; jaConectada: boolean }>;
}

const ESTILO = `
:root{color-scheme:light dark;--papel:#f6f5f2;--superficie:#fff;--tinta:#1c1b19;--grafite:#6b6a65;--nevoa:#e6e4de;--acento:#2f6b57;--perigo:#a33a2b;--sobre-acento:#fff}
@media (prefers-color-scheme:dark){:root{--papel:#161615;--superficie:#1f1f1d;--tinta:#edebe6;--grafite:#a09e97;--nevoa:#2e2d2a;--acento:#6fb59a;--perigo:#e0705f;--sobre-acento:#161615}}
*{box-sizing:border-box}
body{margin:0;background:var(--papel);color:var(--tinta);font:14px/1.5 ui-sans-serif,-apple-system,"SF Pro Text","Segoe UI",system-ui,sans-serif}
main{max-width:720px;margin:0 auto;padding:28px 20px 40px}
h1{font-size:22px;font-weight:650;letter-spacing:-.01em;line-height:1.25;margin:0}
h2{font-size:16px;font-weight:600;margin:0 0 4px}
p{margin:0}
.topo{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:16px}
.contagem,.meta,.nota,small{color:var(--grafite)}
.contagem{margin-top:2px}
.meta,small{font-size:12px}
form{margin:0}
button,.botao{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 16px;border:1px solid var(--nevoa);border-radius:10px;background:transparent;color:var(--tinta);font:inherit;font-weight:500;cursor:pointer;text-decoration:none}
button:hover,.botao:hover{border-color:var(--grafite)}
button:active,.botao:active{transform:translateY(1px)}
button:focus-visible,.botao:focus-visible,summary:focus-visible,input:focus-visible{outline:2px solid var(--acento);outline-offset:2px}
button.principal{background:var(--acento);border-color:var(--acento);color:var(--sobre-acento);min-height:44px}
button.principal:hover{filter:brightness(1.06)}
button.secundario{border-color:var(--acento);color:var(--acento)}
button.link{min-height:0;padding:0;border:0;border-radius:4px;background:none;color:var(--perigo);font-size:13px}
button.link:hover{text-decoration:underline}
.aviso{margin:0 0 16px;padding:10px 14px;border-radius:10px;background:color-mix(in srgb,var(--acento) 8%,transparent);color:var(--acento)}
.aviso.erro{background:color-mix(in srgb,var(--perigo) 8%,transparent);color:var(--perigo)}
.aviso.info{background:var(--nevoa);color:var(--tinta)}
.clientes{border-top:1px solid var(--nevoa)}
.cliente{position:relative;padding:16px 0;border-bottom:1px solid var(--nevoa)}
.linha1{display:flex;align-items:baseline;gap:8px;padding-right:56px;flex-wrap:wrap}
.nome{font-size:15px;font-weight:600}
.selo{padding:0 8px;border:1px solid var(--acento);border-radius:999px;color:var(--acento);font-size:12px;line-height:20px}
.linha1 .meta{margin-left:auto}
.fichas{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-wrap:wrap;gap:8px 16px}
.ficha{display:inline-flex;align-items:center;gap:8px;font-size:14px;font-weight:500}
.inicial{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:var(--nevoa);color:var(--tinta);font-size:12px;font-weight:600}
.ficha.vazia{font-weight:400;color:var(--grafite)}
.ficha.vazia.falha{color:var(--perigo)}
details.editar summary{position:absolute;top:16px;right:0;list-style:none;cursor:pointer;color:var(--acento);font-size:12px;border-radius:4px}
details.editar summary::-webkit-details-marker{display:none}
.editor{margin-top:14px;padding-top:14px;border-top:1px dashed var(--nevoa);display:flex;flex-direction:column;gap:14px}
.editor form.nome-cliente{display:flex;flex-direction:column;gap:6px}
.editor .campo-linha{display:flex;gap:8px}
label{font-size:13px;font-weight:500}
input[type=text],input[type=password]{flex:1;min-width:0;min-height:40px;padding:0 12px;border:1px solid var(--nevoa);border-radius:10px;background:var(--papel);color:var(--tinta);font:inherit}
input[type=password]{font-family:ui-monospace,"SF Mono",Menlo,monospace}
.repetidas{margin-top:12px;color:var(--grafite)}
.repetidas summary{cursor:pointer}
.repetidas p{margin-top:6px;font-size:13px}
.adicionar{margin-top:24px;padding:20px;background:var(--superficie);border:1px solid var(--nevoa);border-radius:14px}
.adicionar>p{color:var(--grafite);margin:0 0 14px}
.adicionar form.verificar{display:flex;flex-direction:column;gap:12px}
.campo{display:flex;flex-direction:column;gap:6px}
.acoes{display:flex;justify-content:flex-end;gap:8px;align-items:center;margin-top:4px}
.encontradas{margin-top:16px;padding-top:16px;border-top:1px solid var(--nevoa)}
.encontradas .fichas{margin:0 0 12px}
.rodape{margin-top:20px;font-size:12px;color:var(--grafite)}
.confirmacao{max-width:520px}
.confirmacao h1{margin-bottom:12px}
.confirmacao .acoes{justify-content:flex-start;margin-top:20px}
a{color:var(--acento)}
@media (max-width:519px){
main{padding:20px 14px 32px}
.topo{flex-direction:column;align-items:stretch}
.topo form{order:2}.topo form button,.acoes button,.acoes .botao,.editor button{width:100%}
.editor .campo-linha{flex-direction:column}
.acoes{flex-direction:column-reverse;align-items:stretch}
button.link{width:auto}
.linha1 .meta{margin-left:0}
}
`;

function pagina(titulo: string, corpo: string, classe = ""): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(titulo)}</title>
<style>${ESTILO}</style>
</head>
<body>
<main${classe ? ` class="${classe}"` : ""}>
${corpo}
</main>
</body>
</html>
`;
}

const campoOculto = (nome: string, valor: string): string => `<input type="hidden" name="${esc(nome)}" value="${esc(valor)}">`;

export class PaginaDeContas {
  readonly url: string;
  readonly #ctx: Contexto;
  readonly #codigo: string;
  readonly #servidor: Server;
  readonly #porta: number;
  #cancelarRelogio: (() => void) | null = null;
  #verificado: Verificado | null = null;
  #fechada = false;

  private constructor(ctx: Contexto, codigo: string, servidor: Server, porta: number) {
    this.#ctx = ctx;
    this.#codigo = codigo;
    this.#servidor = servidor;
    this.#porta = porta;
    this.url = `http://127.0.0.1:${porta}/${codigo}/`;
  }

  get aberta(): boolean {
    return !this.#fechada;
  }

  /** Sobe o servidor em 127.0.0.1, porta aleatória livre. */
  static async iniciar(ctx: Contexto): Promise<PaginaDeContas> {
    const codigo = randomBytes(32).toString("base64url");
    let pagina: PaginaDeContas | null = null;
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
    pagina = new PaginaDeContas(ctx, codigo, servidor, port);
    pagina.reiniciarRelogio();
    log(`[instagram-mcp] página de contas aberta na porta ${port}.`);
    return pagina;
  }

  /** Recomeça a contagem dos 10 minutos (cada ação na página e cada nova chamada da ferramenta). */
  reiniciarRelogio(): void {
    if (this.#fechada) return;
    this.#cancelarRelogio?.();
    const agendar =
      this.#ctx.agendar ??
      ((fazer: () => void, ms: number) => {
        const t = setTimeout(fazer, ms);
        t.unref();
        return () => clearTimeout(t);
      });
    this.#cancelarRelogio = agendar(() => this.fechar("tempo"), TEMPO_DA_PAGINA_MS);
  }

  fechar(motivo: "concluir" | "tempo" | "teste" = "concluir"): void {
    if (this.#fechada) return;
    this.#fechada = true;
    this.#cancelarRelogio?.();
    this.#cancelarRelogio = null;
    this.#verificado = null;
    if (this.#ctx.paginaDeContas === this) this.#ctx.paginaDeContas = null;
    this.#servidor.close();
    this.#servidor.closeAllConnections();
    log(`[instagram-mcp] página de contas fechada (${motivo === "tempo" ? "10 minutos sem ação" : motivo === "concluir" ? "o dono concluiu" : "encerrada"}).`);
  }

  // ---- HTTP ----

  #cabecalhos(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      // Sem `no-referrer`: com ele os navegadores mandam `Origin: null` nos formulários, e a página perderia a conferência da origem.
      // `same-origin` também não vaza o endereço (que leva o código) para nenhum outro site.
      "referrer-policy": "same-origin",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      ...extra,
    };
  }

  #recusar(res: ServerResponse, status: number, texto: string): void {
    res.writeHead(status, this.#cabecalhos({ "content-type": "text/plain; charset=utf-8", connection: "close" }));
    res.end(texto);
  }

  #html(res: ServerResponse, html: string, extra: Record<string, string> = {}): void {
    res.writeHead(200, this.#cabecalhos(extra));
    res.end(html);
  }

  async #tratar(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const remoto = req.socket.remoteAddress ?? "";
      if (remoto !== "127.0.0.1" && remoto !== "::ffff:127.0.0.1") return this.#recusar(res, 403, "Recusado.");
      if (req.headers.host !== `127.0.0.1:${this.#porta}`) return this.#recusar(res, 403, "Recusado.");
      const caminho = new URL(req.url ?? "/", `http://127.0.0.1:${this.#porta}`).pathname;
      const partes = caminho.split("/");
      // partes: ["", codigo, resto...]
      if (partes.length < 2 || partes[0] !== "" || !this.#codigoConfere(partes[1] ?? "")) return this.#recusar(res, 404, "Não encontrado.");
      const resto = partes.slice(2).join("/");
      if (partes.length === 2) {
        res.writeHead(302, this.#cabecalhos({ location: `/${this.#codigo}/`, "content-type": "text/plain; charset=utf-8" }));
        res.end();
        return;
      }
      const metodo = req.method ?? "GET";
      if (metodo === "GET") {
        if (resto !== "") return this.#recusar(res, 404, "Não encontrado.");
        this.reiniciarRelogio();
        // Abrir ou recarregar a página refaz a descoberta (no máximo a cada 30 s): conta nova compartilhada aparece sozinha.
        await this.#ctx.contas.atualizar();
        return this.#html(res, await this.#paginaInicial());
      }
      if (metodo !== "POST") return this.#recusar(res, 405, "Método não aceito.");
      if (req.headers.origin !== `http://127.0.0.1:${this.#porta}`) return this.#recusar(res, 403, "Recusado.");
      const corpo = await lerCorpo(req);
      if (corpo === null) return this.#recusar(res, 413, "Pedido grande demais.");
      const form = new URLSearchParams(corpo);
      this.reiniciarRelogio();
      switch (resto) {
        case "verificar":
          return this.#html(res, await this.#paginaInicial(await this.#verificar(form.get("token") ?? "", limparNome(form.get("nome") ?? ""))));
        case "renomear":
          return this.#html(res, await this.#paginaInicial(await this.#renomear(form.get("ref") ?? "", limparNome(form.get("nome") ?? ""))));
        case "adicionar":
          return this.#html(res, await this.#paginaInicial(await this.#adicionar(form.get("id") ?? "")));
        case "remover":
          return this.#html(res, await this.#paginaDeConfirmacao(form.get("ref") ?? ""));
        case "remover-confirmado":
          return this.#html(res, await this.#paginaInicial(await this.#remover(form.get("ref") ?? "")));
        case "concluir": {
          this.#html(res, pagina("Contas", `<h1>Contas</h1>\n<p class="nota">Pronto, pode fechar esta aba.</p>`), { connection: "close" });
          res.once("finish", () => this.fechar("concluir"));
          return;
        }
        default:
          return this.#recusar(res, 404, "Não encontrado.");
      }
    } catch (erro) {
      log(`[instagram-mcp] página de contas: ${limpar(erro instanceof Error ? erro.message : String(erro))}`);
      if (!res.headersSent) this.#recusar(res, 500, "Algo deu errado. Tente de novo.");
      else res.end();
    }
  }

  #codigoConfere(recebido: string): boolean {
    const a = Buffer.from(recebido);
    const b = Buffer.from(this.#codigo);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  // ---- ações ----

  async #verificar(bruto: string, nome: string): Promise<Aviso> {
    this.#verificado = null;
    const { tokens } = separarTokens(bruto);
    if (tokens.length === 0) return { tipo: "erro", texto: "Cole o token no campo e clique em Verificar. Nada foi guardado." };
    if (tokens.length > 1) return { tipo: "erro", texto: "Cole um token por vez. Nada foi guardado." };
    const token = tokens[0]!;
    if (!token.startsWith("EAA")) return { tipo: "erro", texto: "Isso não parece um token da Meta (todo token começa com EAA). Nada foi guardado." };
    const lista = await lerListaDeTokens(this.#ctx.cofre, this.#ctx.armazemDeExtras);
    if (lista.tokens.includes(token)) return { tipo: "erro", texto: "Esse token já está conectado. Nada foi guardado." };
    const achado = await descobrirContas({ config: this.#ctx.config, tokens: [token], pasta: null });
    const t = achado.tokens[0]!;
    if (!t.ok) return { tipo: "erro", texto: `Não consegui usar esse token: ${t.motivo ?? "a Meta recusou"}. Nada foi guardado.` };
    const portfolio = t.usuario ? `Token do portfólio "${t.usuario}".` : "Token válido.";
    if (achado.contas.length === 0) {
      return { tipo: "erro", texto: `${portfolio} Não encontrei nenhuma conta do Instagram nele. Compartilhe a conta com o portfólio na Meta e gere o token de novo. Nada foi guardado.` };
    }
    await this.#ctx.contas.esperar();
    const conectadas = new Set(this.#ctx.contas.contas.map((c) => c.id));
    const contas = achado.contas.map((c) => ({ id: c.id, arroba: c.conta.arroba, jaConectada: conectadas.has(c.id) }));
    const novas = contas.filter((c) => !c.jaConectada).length;
    const nomes = contas.map((c) => `${c.arroba ? `@${c.arroba}` : c.id}${c.jaConectada ? " (já conectada)" : ""}`);
    const achei = `${portfolio} Encontrei ${plural(contas.length, "conta", "contas")}: ${juntar(nomes)}.`;
    if (novas === 0) return { tipo: "info", texto: `${achei} Todas já estão conectadas: não há o que adicionar.` };
    this.#verificado = { id: randomBytes(16).toString("base64url"), token, nome, contas };
    return { tipo: "ok", texto: achei };
  }

  async #adicionar(id: string): Promise<Aviso> {
    const v = this.#verificado;
    if (!v || v.id !== id) return { tipo: "erro", texto: "A verificação venceu. Cole o token e clique em Verificar de novo. Nada foi guardado." };
    this.#verificado = null;
    const armazem = this.#ctx.armazemDeExtras;
    const lista = await lerListaDeTokens(this.#ctx.cofre, armazem);
    if (lista.tokens.includes(v.token)) return { tipo: "erro", texto: "Esse token já está conectado. Nada foi guardado." };
    const extras = lista.tokens.slice(lista.doCampo);
    try {
      await armazem.gravar([...extras, v.token]);
    } catch (erro) {
      log(`[instagram-mcp] página de contas: não consegui guardar o token novo: ${limpar(erro instanceof Error ? erro.message : String(erro))}`);
      return { tipo: "erro", texto: "Não consegui guardar o token no cofre do computador. Nada foi guardado." };
    }
    const posicao = lista.tokens.length + 1;
    if (v.nome !== "") {
      try {
        gravarCliente(refDoToken(v.token), v.nome, this.#ctx.caminhoConfiguracao);
      } catch (erro) {
        log(`[instagram-mcp] página de contas: não consegui guardar o nome do cliente: ${limpar(erro instanceof Error ? erro.message : String(erro))}`);
      }
    }
    await this.#avisarAsCopias();
    const novas = v.contas.filter((c) => !c.jaConectada);
    log(`[instagram-mcp] página de contas: token ${posicao} adicionado (${plural(novas.length, "conta nova", "contas novas")}).`);
    const doWorker = await reenviarTokensDaPagina(this.#ctx);
    return { tipo: "ok", texto: `Pronto: adicionei ${plural(novas.length, "conta", "contas")}: ${juntar(novas.map((c) => (c.arroba ? `@${c.arroba}` : c.id)))}. Já valem, sem reiniciar.${doWorker ? ` ${doWorker}` : ""}` };
  }

  /** Acha o token da página pelo `ref` (nunca pelo valor) e a posição dele na lista. */
  async #acharExtra(ref: string): Promise<{ token: string; posicao: number; extras: string[]; doCampo: number } | null> {
    const lista = await lerListaDeTokens(this.#ctx.cofre, this.#ctx.armazemDeExtras);
    const extras = lista.tokens.slice(lista.doCampo);
    const i = extras.findIndex((t) => ref !== "" && refDoToken(t) === ref);
    return i < 0 ? null : { token: extras[i]!, posicao: lista.doCampo + i + 1, extras, doCampo: lista.doCampo };
  }

  async #paginaDeConfirmacao(ref: string): Promise<string> {
    await this.#ctx.contas.esperar();
    const achado = await this.#acharExtra(ref);
    if (!achado) return await this.#paginaInicial({ tipo: "erro", texto: "Não achei esse token entre os adicionados pela página. Nada foi removido." });
    const t = this.#ctx.contas.tokens.find((x) => x.ref === ref);
    const contas = this.#ctx.contas.contas.filter((c) => t !== undefined && c.indiceDoToken === t.posicao - 1);
    const nome = t ? nomeDoTokenNaTela(t) : `token ${achado.posicao}`;
    const frase =
      contas.length > 0
        ? `Remover este token tira ${juntar(contas.map(nomeDaConta))}. Confirmar?`
        : `Remover o ${nome}${t && !t.ok ? ", que falhou," : ""} não tira nenhuma conta. Confirmar?`;
    return pagina(
      "Remover token",
      `<h1>Remover token</h1>\n<p>${esc(frase)}</p>\n<div class="acoes">\n<a class="botao" href="./">Voltar</a>\n<form method="post" action="remover-confirmado">${campoOculto("ref", ref)}<button type="submit" class="principal">Remover</button></form>\n</div>`,
      "confirmacao",
    );
  }

  async #remover(ref: string): Promise<Aviso> {
    const achado = await this.#acharExtra(ref);
    if (!achado) return { tipo: "erro", texto: "Não achei esse token entre os adicionados pela página. Nada foi removido." };
    const t = this.#ctx.contas.tokens.find((x) => x.ref === ref);
    const tiradas = this.#ctx.contas.contas.filter((c) => t !== undefined && c.indiceDoToken === t.posicao - 1).map(nomeDaConta);
    try {
      await this.#ctx.armazemDeExtras.gravar(achado.extras.filter((x) => x !== achado.token));
    } catch (erro) {
      log(`[instagram-mcp] página de contas: não consegui remover o token: ${limpar(erro instanceof Error ? erro.message : String(erro))}`);
      return { tipo: "erro", texto: "Não consegui mexer no cofre do computador. Nada foi removido." };
    }
    await this.#avisarAsCopias();
    log(`[instagram-mcp] página de contas: token ${achado.posicao} removido.`);
    const doWorker = await reenviarTokensDaPagina(this.#ctx);
    return { tipo: "ok", texto: `${tiradas.length > 0 ? `Removi o token ${achado.posicao}: saíram ${juntar(tiradas)}.` : `Removi o token ${achado.posicao}.`}${doWorker ? ` ${doWorker}` : ""}` };
  }

  /** Dá (ou, vazio, tira) o nome de cliente de um token já conectado. Só o nome vai para configuracao.json. */
  async #renomear(ref: string, nome: string): Promise<Aviso> {
    await this.#ctx.contas.esperar();
    const t = this.#ctx.contas.tokens.find((x) => ref !== "" && x.ref === ref);
    if (!t) return { tipo: "erro", texto: "Não achei esse token. Nada foi mudado." };
    try {
      this.#ctx.contas.clientes = gravarCliente(ref, nome, this.#ctx.caminhoConfiguracao);
    } catch (erro) {
      log(`[instagram-mcp] página de contas: não consegui guardar o nome do cliente: ${limpar(erro instanceof Error ? erro.message : String(erro))}`);
      return { tipo: "erro", texto: "Não consegui guardar o nome. Nada foi mudado." };
    }
    try {
      subirContasVersao(this.#ctx.caminhoConfiguracao);
    } catch {
      // as outras cópias só vão notar na próxima descoberta
    }
    return { tipo: "ok", texto: nome === "" ? `Tirei o nome do token ${t.posicao}: vale o nome do portfólio.` : `Pronto: o token ${t.posicao} agora é "${nome}".` };
  }

  /** Sobe `contas_versao` (as outras cópias leem) e refaz a descoberta desta cópia, na hora. */
  async #avisarAsCopias(): Promise<void> {
    let versao: number | undefined;
    try {
      versao = subirContasVersao(this.#ctx.caminhoConfiguracao);
    } catch (erro) {
      log(`[instagram-mcp] página de contas: não consegui avisar as outras cópias: ${limpar(erro instanceof Error ? erro.message : String(erro))}`);
    }
    await this.#ctx.contas.recarregar(versao);
  }

  // ---- telas ----

  async #paginaInicial(aviso?: Aviso): Promise<string> {
    const registro = this.#ctx.contas;
    await registro.esperar();
    return montarTelaInicial({
      aviso,
      clientes: registro.tokens.map((t) => {
        const dele = (registro.contas as ContaDoRegistro[]).filter((c) => c.indiceDoToken === t.posicao - 1);
        return {
          ref: t.ref,
          posicao: t.posicao,
          nome: registro.nomeDoCliente(t),
          nomeDado: registro.clientes[t.ref] ?? "",
          daPagina: t.origem === "pagina",
          ok: t.ok,
          motivo: t.motivo,
          contas: dele.map(nomeDaConta),
        };
      }),
      totalDeContas: registro.contas.length,
      repetidas: registro.repetidas.map((r) => `${r.arroba ? `@${r.arroba}` : r.id} aparece nos tokens ${r.token_mantido} e ${r.token_ignorado}: vale o token ${r.token_mantido}.`),
      erroDeLeitura: registro.erroDeLeitura ?? null,
      verificado: this.#verificado ? { id: this.#verificado.id, contas: this.#verificado.contas.map((c) => ({ nome: c.arroba ? `@${c.arroba}` : c.id, jaConectada: c.jaConectada })) } : null,
    });
  }
}

/** O que a tela inicial mostra. Só texto e números: o token nunca entra aqui. */
export interface DadosDaTela {
  aviso?: Aviso | undefined;
  clientes: Array<{
    ref: string;
    posicao: number;
    /** O nome que a tela mostra (o dado pelo dono, senão o do portfólio, senão "token N"). */
    nome: string;
    /** O nome que o dono deu (vazio se não deu). */
    nomeDado: string;
    daPagina: boolean;
    ok: boolean;
    motivo?: string | null | undefined;
    contas: string[];
  }>;
  totalDeContas: number;
  repetidas: string[];
  erroDeLeitura: string | null;
  verificado: { id: string; contas: Array<{ nome: string; jaConectada: boolean }> } | null;
}

const inicialDe = (nome: string): string => esc(nome.replace(/^@/, "").charAt(0).toUpperCase() || "?");
const ficha = (nome: string, nota = ""): string => `<li class="ficha"><span class="inicial" aria-hidden="true">${inicialDe(nome)}</span><span>${esc(nome)}</span>${nota ? ` <small>${esc(nota)}</small>` : ""}</li>`;

/** Monta o HTML da tela inicial. Sem acesso a nada de fora: dá para chamar com dados de exemplo. */
export function montarTelaInicial(d: DadosDaTela): string {
  const linhas = d.clientes.map((c) => {
    const semNome = c.nomeDado === "";
    const fichas = c.contas.map((n) => ficha(n));
    if (!c.ok) fichas.push(`<li class="ficha vazia falha">falhou: ${esc(c.motivo ?? "sem motivo")}</li>`);
    else if (c.contas.length === 0) fichas.push(`<li class="ficha vazia">sem contas</li>`);
    const remover = c.daPagina
      ? `\n<form method="post" action="remover">${campoOculto("ref", c.ref)}<button type="submit" class="link">Remover este token</button></form>`
      : "";
    return `<article class="cliente">
<div class="linha1"><span class="nome">${esc(c.nome)}</span>${semNome ? ` <small>sem nome</small>` : ""}${c.daPagina ? "" : ` <span class="selo">da extensão</span>`}${c.nome === `token ${c.posicao}` ? "" : `<span class="meta">token ${c.posicao}</span>`}</div>
<ul class="fichas">
${fichas.join("\n")}
</ul>
<details class="editar">
<summary>Editar</summary>
<div class="editor">
<form method="post" action="renomear" class="nome-cliente">${campoOculto("ref", c.ref)}<label for="nome-${c.posicao}">Nome do cliente</label><div class="campo-linha"><input type="text" id="nome-${c.posicao}" name="nome" maxlength="60" autocomplete="off" value="${esc(c.nomeDado)}" placeholder="Ex.: Loja da Ana"><button type="submit">Salvar nome</button></div></form>${remover}
</div>
</details>
</article>`;
  });
  const lista = linhas.length === 0 ? `<p class="nota">Nenhuma conta conectada agora. ${esc(d.erroDeLeitura ?? "")}</p>` : `<div class="clientes">\n${linhas.join("\n")}\n</div>`;
  const repetidas =
    d.repetidas.length > 0
      ? `<details class="repetidas">\n<summary>${esc(plural(d.repetidas.length, "conta aparece", "contas aparecem"))} em mais de um token</summary>\n${d.repetidas.map((r) => `<p>${esc(r)}</p>`).join("\n")}\n</details>`
      : "";
  const v = d.verificado;
  const novas = v ? v.contas.filter((c) => !c.jaConectada).length : 0;
  const encontradas = v
    ? `\n<div class="encontradas">\n<ul class="fichas">\n${v.contas.map((c) => ficha(c.nome, c.jaConectada ? "já conectada" : "")).join("\n")}\n</ul>\n<form method="post" action="adicionar" class="acoes">${campoOculto("id", v.id)}<button type="submit" class="principal">Adicionar ${esc(plural(novas, "conta", "contas"))}</button></form>\n</div>`
    : "";
  const avisoHtml = d.aviso ? `<div class="aviso ${d.aviso.tipo}">${d.aviso.tipo === "ok" ? "&#10003; " : ""}${esc(d.aviso.texto)}</div>\n` : "";
  return pagina(
    "Contas",
    `<div class="topo">
<div>
<h1>Contas</h1>
<p class="contagem">${esc(`${plural(d.clientes.length, "cliente", "clientes")} · ${plural(d.totalDeContas, "conta", "contas")}`)}</p>
</div>
<form method="post" action="concluir"><button type="submit" class="secundario">Concluir</button></form>
</div>
${avisoHtml}${lista}
${repetidas}
<section class="adicionar">
<h2>Adicionar conta</h2>
<p>Cole o token de outro portfólio. As contas que ele alcança aparecem para você confirmar.</p>
<form method="post" action="verificar" autocomplete="off" class="verificar">
<div class="campo"><label for="token">Token</label><input type="password" id="token" name="token" autocomplete="off" spellcheck="false"></div>
<div class="campo"><label for="nome-novo">Nome do cliente (opcional)</label><input type="text" id="nome-novo" name="nome" maxlength="60" autocomplete="off"></div>
<div class="acoes"><button type="submit" class="principal">Verificar</button></div>
</form>${encontradas}
</section>
<p class="rodape">Vale na hora, sem reiniciar. O token não passa pelo chat.</p>`,
  );
}

/** Lê o corpo de um POST (até 16 KB). `null` quando passa do limite. */
function lerCorpo(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolver, rejeitar) => {
    const partes: Buffer[] = [];
    let total = 0;
    req.on("data", (parte: Buffer) => {
      total += parte.length;
      if (total > LIMITE_DO_CORPO) {
        resolver(null);
        req.destroy();
        return;
      }
      partes.push(parte);
    });
    req.on("end", () => resolver(Buffer.concat(partes).toString("utf8")));
    req.on("error", rejeitar);
  });
}

// ---- a ferramenta ----

export interface PaginaAberta {
  url: string;
  frase: string;
}

/**
 * `ig_gerenciar_contas`: sobe a página (ou reaproveita a que já está aberta) e devolve o endereço e a frase para o Claude.
 * O conector nunca abre navegador: quem abre a página é o Claude, no navegador interno do app.
 */
export async function abrirPaginaDeContas(ctx: Contexto): Promise<PaginaAberta> {
  let pagina = ctx.paginaDeContas;
  if (pagina && pagina.aberta) pagina.reiniciarRelogio();
  else {
    pagina = await PaginaDeContas.iniciar(ctx);
    ctx.paginaDeContas = pagina;
  }
  const frase = `A página de contas está pronta: ${pagina.url}. Abra no navegador do Claude, ao lado. O token é colado só nela, nunca no chat. Ela fecha sozinha em 10 minutos.`;
  return { url: pagina.url, frase };
}
