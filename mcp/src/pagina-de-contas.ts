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
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#f1eee8;color:#1c1b19;font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{max-width:720px;margin:32px auto;padding:0 16px}
.cartao{background:#fff;border:1px solid #e0dcd3;border-radius:16px;padding:24px 28px}
h1{font-size:24px;margin:0 0 4px}
h2{font-size:18px;margin:28px 0 8px}
.sub{color:#6d6a63;margin:0 0 12px}
ul.contas{list-style:none;margin:0;padding:0;border:1px solid #e0dcd3;border-radius:12px}
ul.contas li{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 14px;border-top:1px solid #e0dcd3}
ul.contas li:first-child{border-top:0}
small,.nota{color:#6d6a63}
.erro-linha{color:#9a2b1d}
form{margin:0}
.cliente{margin:0 0 16px}
.cabeca{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.cabeca form,.cabeca span{margin-left:auto}
.renomear{margin-top:6px}
input[type=text]{flex:1;min-width:0;padding:8px 12px;border:1px solid #c9c4b8;border-radius:10px;font-size:15px}
.linha{display:flex;gap:8px}
input[type=password]{flex:1;min-width:0;padding:10px 12px;border:1px solid #c9c4b8;border-radius:10px;font-size:16px}
button{padding:8px 16px;border:1px solid #888;border-radius:10px;background:#fff;font-size:15px;cursor:pointer}
button:hover{background:#f6f4ef}
.aviso{margin:14px 0;padding:10px 14px;border-radius:10px}
.aviso.ok{background:#e4f0d9;color:#1f4d12}
.aviso.erro{background:#f8e0dc;color:#7d2418}
.aviso.info{background:#ece9e1;color:#3b3934}
.acoes{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}
.rodape{margin-top:24px;display:flex;justify-content:space-between;align-items:center;gap:12px}
a{color:#0b57b0}
`;

function pagina(titulo: string, corpo: string): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(titulo)}</title>
<style>${ESTILO}</style>
</head>
<body>
<main>
<div class="cartao">
${corpo}
</div>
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
          this.#html(res, pagina("Contas do Instagram", `<h1>Contas do Instagram</h1>\n<p>Pronto, pode fechar esta aba.</p>`), { connection: "close" });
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
      `<h1>Remover token</h1>\n<p>${esc(frase)}</p>\n<div class="acoes">\n<a href="./">Voltar</a>\n<form method="post" action="remover-confirmado">${campoOculto("ref", ref)}<button type="submit">Remover</button></form>\n</div>`,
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
    const botaoRemover = (t: TokenDoRegistro): string =>
      t.origem === "pagina" ? `<form method="post" action="remover">${campoOculto("ref", t.ref)}<button type="submit">Remover</button></form>` : `<span class="nota">do campo da extensão</span>`;
    const blocos: string[] = [];
    for (const t of registro.tokens) {
      const dele = (registro.contas as ContaDoRegistro[]).filter((c) => c.indiceDoToken === t.posicao - 1);
      const nomeCliente = registro.nomeDoCliente(t);
      const itens = dele.map((c) => `<li><span>${esc(nomeDaConta(c))}</span></li>`);
      if (!t.ok) itens.push(`<li><span class="erro-linha">falhou: ${esc(t.motivo ?? "sem motivo")}</span></li>`);
      else if (dele.length === 0) itens.push(`<li><span class="nota">sem contas</span></li>`);
      blocos.push(
        `<section class="cliente">
<div class="cabeca"><strong>${esc(nomeCliente)}</strong>${nomeCliente === `token ${t.posicao}` ? "" : ` <small>· token ${t.posicao}</small>`}${botaoRemover(t)}</div>
<ul class="contas">
${itens.join("\n")}
</ul>
<form method="post" action="renomear" class="linha renomear">${campoOculto("ref", t.ref)}<input type="text" name="nome" maxlength="60" autocomplete="off" aria-label="Nome do cliente" value="${esc(registro.clientes[t.ref] ?? "")}" placeholder="Nome do cliente (ex.: Loja da Ana)"><button type="submit">Renomear</button></form>
</section>`,
      );
    }
    const linhas = blocos;
    const repetidas = registro.repetidas.map((r) => `<p class="nota">${esc(`${r.arroba ? `@${r.arroba}` : r.id} aparece nos tokens ${r.token_mantido} e ${r.token_ignorado}: vale o token ${r.token_mantido}.`)}</p>`);
    const vazio = linhas.length === 0 ? `<p class="nota">Nenhuma conta conectada agora. ${esc(registro.erroDeLeitura ?? "")}</p>` : linhas.join("\n");
    const verificado = this.#verificado;
    const novas = verificado ? verificado.contas.filter((c) => !c.jaConectada).length : 0;
    const botaoAdicionar = verificado
      ? `<form method="post" action="adicionar" class="acoes">${campoOculto("id", verificado.id)}<button type="submit">Adicionar ${esc(plural(novas, "conta", "contas"))}</button></form>`
      : "";
    const avisoHtml = aviso ? `<div class="aviso ${aviso.tipo}">${aviso.tipo === "ok" ? "&#10003; " : ""}${esc(aviso.texto)}</div>` : "";
    return pagina(
      "Contas do Instagram",
      `<h1>Contas do Instagram</h1>
${avisoHtml}
<p class="sub">Conectadas agora</p>
${vazio}
${repetidas.join("\n")}
<h2>Adicionar conta</h2>
<form method="post" action="verificar" autocomplete="off">
<div class="linha"><input type="text" name="nome" maxlength="60" autocomplete="off" aria-label="Nome do cliente (opcional)" placeholder="Nome do cliente (opcional)"></div>
<div class="linha" style="margin-top:8px"><input type="password" name="token" autocomplete="off" spellcheck="false" aria-label="Token do Instagram" placeholder="Cole o token (começa com EAA)"><button type="submit">Verificar</button></div>
</form>
${botaoAdicionar}
<div class="rodape">
<span class="nota">Vale na hora, sem reiniciar. O token não passa pelo chat.</span>
<form method="post" action="concluir"><button type="submit">Concluir</button></form>
</div>`,
    );
  }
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

/** Abre o endereço no navegador padrão: Mac `open`; Windows `cmd /c start "" <url>`; Linux `xdg-open`. Sempre `execFile`, sem shell. */
export async function abrirNoNavegador(ctx: Pick<Contexto, "executar">, url: string, plataforma: string = process.platform): Promise<boolean> {
  const [comando, args] = plataforma === "darwin" ? ["open", [url]] : plataforma === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    return (await ctx.executar(comando as string, args as string[])).codigo === 0;
  } catch {
    return false;
  }
}

export interface PaginaAberta {
  url: string;
  frase: string;
  /** Falso quando o navegador não abriu (a frase manda o dono abrir o endereço). */
  navegador: boolean;
}

/** `ig_gerenciar_contas`: sobe a página (ou reaproveita a que já está aberta), abre o navegador e devolve a frase para o Claude. */
export async function abrirPaginaDeContas(ctx: Contexto): Promise<PaginaAberta> {
  let pagina = ctx.paginaDeContas;
  if (pagina && pagina.aberta) pagina.reiniciarRelogio();
  else {
    pagina = await PaginaDeContas.iniciar(ctx);
    ctx.paginaDeContas = pagina;
  }
  const navegador = await abrirNoNavegador(ctx, pagina.url);
  const resto = "O token não passa por aqui. A página fecha sozinha em 10 minutos.";
  const frase = navegador
    ? `Abri a página para você adicionar ou remover contas: ${pagina.url}. ${resto}`
    : `Não consegui abrir o navegador. Abra você esta página para adicionar ou remover contas: ${pagina.url}. ${resto}`;
  return { url: pagina.url, frase, navegador };
}
