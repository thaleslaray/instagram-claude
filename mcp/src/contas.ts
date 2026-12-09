// 0.10.0: várias contas do Instagram no mesmo conector.
//
// No login unificado, um token cobre todas as contas que o cliente compartilhou no portfólio da Meta (o usuário do sistema de
// `/me`), e contas de portfólios diferentes exigem um token para cada. Na partida, para cada token do cofre: `/me` (o nome do usuário
// do sistema) e `/me/assigned_instagram_accounts` (id e @ de cada conta). O registro guarda, por conta, o cliente da Graph do token
// dela; por token, o nome do usuário do sistema e, se ele falhou, o motivo. Por dentro a conta é o ID numérico.
//
// Cada ferramenta recebe a conta pelo parâmetro `conta` (o @ com ou sem "@", ou o ID). `contextoDaConta` devolve o Contexto daquela
// chamada: o cliente do token dela, o ID dela, o @ dela, as pastas dela e a autorização vista só dela. Nada aqui lê, mostra ou devolve
// o valor de um token: na tela, o token é "token 2" e o nome do usuário do sistema.

import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { CofreEmMemoria, mensagemSemToken, type Cofre } from "./cofre.ts";
import { pastaDaConta, type Config } from "./config.ts";
import type { Contexto } from "./contexto.ts";
import { ErroGraph } from "./erros.ts";
import { ClienteGraph } from "./graph.ts";
import { limpar } from "./segredos.ts";
import type { ContaSalva } from "./sincronia.ts";
import { lerClientes } from "./sincronia.ts";
import { lerListaDeTokens, refDoToken } from "./tokens-extras.ts";

/** Acima disto `ig_contas` avisa que a lista está longa. */
export const LISTA_LONGA_DE_CONTAS = 50;
/** Quantas contas, no máximo, lemos de um token (a Meta pagina de 100 em 100). */
const MAXIMO_DE_CONTAS_POR_TOKEN = 1_000;
/** Se um token falhou na partida, uma chamada de ferramenta tenta de novo, no máximo a cada 30 s (a Meta pode ter caído só na hora). */
export const INTERVALO_DE_NOVA_TENTATIVA_MS = 30_000;
/** Cada cópia confere o número `contas_versao` de configuracao.json no máximo uma vez a cada 2 s. */
export const INTERVALO_DA_CONFERENCIA_DE_VERSAO_MS = 2_000;
/** Fecha as frases de "Há N contas" e de conta desconhecida. */
export const FRASE_PARA_ADICIONAR_CONTA = "Para adicionar uma conta, peça para abrir a página de contas.";

export interface ContaDoRegistro {
  /** O IG ID: a chave de tudo (pastas, autorização, rotas da Graph). O @ pode mudar. */
  id: string;
  /** O @ (sem a arroba) mora aqui para o ctx.conta das ferramentas daquela conta ser este mesmo objeto. */
  conta: { arroba: string | null };
  /** Posição do token na lista, começando em 0. */
  indiceDoToken: number;
  /** O cliente da Graph do token desta conta. */
  graph: ClienteGraph;
  /** O cofre com SÓ o token desta conta (quem manda o token ao webhook lê daqui). Sem ele, vale o cofre geral do Contexto. */
  cofre?: Cofre;
  /** Só na instalação de verdade: `contas/<id>/privados.json` e `publicacoes.json`. Sem eles, valem os do Contexto. */
  caminhoPrivados?: string;
  caminhoPublicacoes?: string;
}

export interface TokenDoRegistro {
  /** Posição na lista, começando em 1 ("token 2"). */
  posicao: number;
  /** De onde veio: do campo da extensão (sem botão de remover) ou da página de contas. */
  origem: "campo" | "pagina";
  /** Identificador curto do token (um resumo, nunca o valor): a página o usa para apontar qual remover. */
  ref: string;
  /** O nome do usuário do sistema (`/me`), quando a Meta o deu. */
  usuario: string | null;
  ok: boolean;
  /** Por que falhou (frase legível, sem o token). */
  motivo: string | null;
  /** IDs das contas que ele alcança. */
  contas: string[];
  graph: ClienteGraph;
  cofre?: Cofre;
}

export interface ContaRepetida {
  id: string;
  arroba: string | null;
  /** O token que vale (a posição, de 1). */
  token_mantido: number;
  /** O token que também alcança a conta e foi deixado de lado. */
  token_ignorado: number;
}

export interface ResultadoDaDescoberta {
  contas: ContaDoRegistro[];
  tokens: TokenDoRegistro[];
  repetidas: ContaRepetida[];
  /** Só quando nem deu para ler os tokens do cofre (Keychain trancado, por exemplo): a frase, sem valor nenhum. */
  erro?: string;
  /** Os nomes de cliente dados pela página (`ref` do token -> nome), lidos de configuracao.json. */
  clientes?: Record<string, string>;
}

export const arrobaOuId = (c: { id: string; conta: { arroba: string | null } }): string => (c.conta.arroba ? `@${c.conta.arroba}` : c.id);

/** Para comparar nomes sem diferenciar maiúscula, acento nem espaço sobrando. */
export const normalizar = (t: string): string => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** A lista das contas em uma frase: "@a, @b e @c". */
export function listaDeContas(contas: readonly { id: string; conta: { arroba: string | null } }[]): string {
  const nomes = contas.map(arrobaOuId);
  return nomes.length > 1 ? `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}` : (nomes[0] ?? "nenhuma");
}

const nomeDoToken = (t: TokenDoRegistro): string => `token ${t.posicao}${t.usuario ? ` (${t.usuario})` : ""}`;

export class RegistroDeContas {
  contas: ContaDoRegistro[] = [];
  tokens: TokenDoRegistro[] = [];
  repetidas: ContaRepetida[] = [];
  /** Contas que a última partida guardou em configuracao.json e que não estão na lista agora (o token delas falhou ou a Meta estava fora). */
  conhecidasDeAntes: ContaSalva[] = [];
  /** Por que nem os tokens se leram da última vez (null quando leu, ainda que vazio). */
  erroDeLeitura: string | null = null;
  /** Os nomes de cliente dados pela página, por `ref` de token (nunca o token). */
  clientes: Record<string, string> = {};
  /** Verdadeiro só no registro de uma conta (os testes e as cópias sem descoberta): não há token para listar nem partida para repetir. `descobrir` o desliga. */
  sintetico: boolean;
  #pronta: Promise<void> = Promise.resolve();
  #refazer: (() => Promise<ResultadoDaDescoberta>) | null = null;
  #depois: ((registro: RegistroDeContas) => void) | null = null;
  #ultimaTentativa = 0;
  #lerVersao: (() => number) | null = null;
  #versaoVista = 0;
  #ultimaConferencia = 0;
  readonly #agora: () => number;

  constructor(opcoes: { sintetico?: boolean; agora?: () => number } = {}) {
    this.sintetico = opcoes.sintetico ?? false;
    this.#agora = opcoes.agora ?? Date.now;
  }

  /**
   * O registro de UMA conta: o que os testes e as cópias sem descoberta usam (o ctx.conta e o cliente da Graph que o Contexto já tem).
   * Sem token para listar: não há o que repetir.
   */
  static unica(id: string, graph: ClienteGraph, conta: { arroba: string | null }, agora?: () => number): RegistroDeContas {
    const registro = new RegistroDeContas({ sintetico: true, ...(agora ? { agora } : {}) });
    if (id !== "") {
      registro.contas = [{ id, conta, indiceDoToken: 0, graph }];
      registro.tokens = [{ posicao: 1, origem: "campo", ref: "", usuario: null, ok: true, motivo: null, contas: [id], graph }];
    }
    return registro;
  }

  /** Liga a descoberta: roda agora (as ferramentas esperam por ela) e se repete se algum token falhou. `depois` roda a cada resultado aplicado. */
  descobrir(refazer: () => Promise<ResultadoDaDescoberta>, depois?: (registro: RegistroDeContas) => void): Promise<void> {
    this.sintetico = false;
    this.contas = [];
    this.tokens = [];
    this.#refazer = refazer;
    this.#depois = depois ?? null;
    this.#pronta = this.#executar();
    return this.#pronta;
  }

  /**
   * Liga a conferência de `contas_versao` (a página de contas de OUTRA cópia sobe esse número quando adiciona ou remove uma conta).
   * Antes de resolver uma conta, `esperar` o lê (no máximo uma vez a cada 2 s) e, se mudou, relê o cofre e refaz a descoberta.
   */
  ligarVersao(ler: () => number): void {
    this.#lerVersao = ler;
    try {
      this.#versaoVista = ler();
    } catch {
      this.#versaoVista = 0;
    }
  }

  /** Refaz a descoberta agora (a cópia que mexeu nos tokens). `versao` é o número que ela acabou de gravar, para não se reler à toa. */
  async recarregar(versao?: number): Promise<void> {
    await this.#pronta;
    if (versao !== undefined) this.#versaoVista = versao;
    if (!this.#refazer) return;
    this.#pronta = this.#executar();
    await this.#pronta;
  }

  /** Espera a descoberta da partida; se algum token falhou há mais de 30 s, tenta de novo antes. */
  async esperar(): Promise<void> {
    await this.#pronta;
    if (this.#lerVersao && this.#refazer) {
      const agora = this.#agora();
      if (agora - this.#ultimaConferencia >= INTERVALO_DA_CONFERENCIA_DE_VERSAO_MS) {
        this.#ultimaConferencia = agora;
        let versao = this.#versaoVista;
        try {
          versao = this.#lerVersao();
        } catch {
          // Arquivo ilegível agora: vale o que já se sabe.
        }
        if (versao !== this.#versaoVista) {
          this.#versaoVista = versao;
          this.#pronta = this.#executar();
          await this.#pronta;
        }
      }
    }
    const faltaAlgo = this.tokens.length === 0 || this.tokens.some((t) => !t.ok);
    if (this.#refazer && faltaAlgo && this.#agora() - this.#ultimaTentativa >= INTERVALO_DE_NOVA_TENTATIVA_MS) {
      this.#pronta = this.#executar();
      await this.#pronta;
    }
  }

  /**
   * Refaz a descoberta se a última foi há 30 s ou mais (no máximo uma a cada 30 s): conta compartilhada há pouco aparece sem reiniciar.
   * Duas chamadas ao mesmo tempo fazem uma descoberta só.
   */
  async atualizar(): Promise<void> {
    await this.esperar();
    if (this.#refazer && this.#agora() - this.#ultimaTentativa >= INTERVALO_DE_NOVA_TENTATIVA_MS) {
      this.#pronta = this.#executar();
      await this.#pronta;
    }
  }

  /** O nome do cliente de um token: o que o dono deu na página, senão o usuário do sistema da Meta, senão "token N". */
  nomeDoCliente(t: TokenDoRegistro): string {
    return this.clientes[t.ref] || t.usuario || `token ${t.posicao}`;
  }

  /** O nome do cliente da conta, só quando o dono deu um nome na página; senão null (o nome técnico do usuário do sistema da Meta não vai para formulário nem resultado). */
  clienteDaConta(c: ContaDoRegistro): string | null {
    const t = this.tokens[c.indiceDoToken];
    return t ? this.clientes[t.ref] || null : null;
  }

  primeira(): ContaDoRegistro | undefined {
    return this.contas[0];
  }

  /** As frases dos tokens que falharam, uma por token ("token 2 (Fulano): o motivo"). */
  falhas(): string[] {
    return this.tokens.filter((t) => !t.ok).map((t) => `${nomeDoToken(t)}: ${t.motivo ?? "falhou"}`);
  }

  async #executar(): Promise<void> {
    this.#ultimaTentativa = this.#agora();
    const anteriores = this.contas.map((c) => ({ id: c.id, arroba: c.conta.arroba }));
    let resultado: ResultadoDaDescoberta;
    try {
      resultado = await this.#refazer!();
    } catch (erro) {
      resultado = { contas: [], tokens: [], repetidas: [], erro: motivoLegivel(erro) };
    }
    this.#aplicar(resultado, anteriores);
  }

  #aplicar(r: ResultadoDaDescoberta, anteriores: ContaSalva[]): void {
    // O @ já conferido por uma ferramenta continua valendo (o objeto é o mesmo que o ctx.conta das ferramentas daquela conta).
    for (const nova of r.contas) {
      const velha = this.contas.find((c) => c.id === nova.id);
      if (velha && nova.conta.arroba === null) nova.conta.arroba = velha.conta.arroba;
    }
    this.contas = r.contas;
    this.tokens = r.tokens;
    this.repetidas = r.repetidas;
    this.erroDeLeitura = r.erro ?? null;
    if (r.clientes) this.clientes = r.clientes;
    const presentes = new Set(r.contas.map((c) => c.id));
    this.conhecidasDeAntes = [...this.conhecidasDeAntes, ...anteriores].filter((c, i, todas) => !presentes.has(c.id) && todas.findIndex((x) => x.id === c.id) === i);
    try {
      this.#depois?.(this);
    } catch {
      // Guardar a lista e mover arquivos é auxiliar: nunca derruba a descoberta.
    }
  }
}

/** O motivo de um token falhar, em uma linha (a frase da Meta traduzida; o "Detalhe da Meta" fica de fora). */
function motivoLegivel(erro: unknown): string {
  const texto = limpar(erro instanceof ErroGraph || erro instanceof Error ? erro.message : String(erro));
  return (texto.split("\n")[0] ?? texto).trim();
}

export interface OpcoesDaDescoberta {
  config: Config;
  /** Os tokens, na ordem: os do campo da extensão e depois os da página de contas. */
  tokens: readonly string[];
  /** Quantos dos primeiros vêm do campo da extensão (padrão: todos). Os demais vêm da página de contas. */
  doCampo?: number;
  /** O IG ID que aparece primeiro (IG_ACCOUNT_ID ou o conta_id salvo), se houver. Só põe a conta na frente; não limita as outras. */
  preferida?: string | null;
  /** A pasta de dados: com ela, cada conta ganha `contas/<id>/privados.json` e `publicacoes.json`. */
  pasta?: string | null;
  /** Troca a criação do cliente da Graph de cada token (testes). Padrão: um cliente com o token em memória. */
  criarGraph?: (token: string) => ClienteGraph;
}

/**
 * Descobre as contas de cada token (`/me` e `/me/assigned_instagram_accounts`). Nunca lança: o token que falha vira um motivo e as contas
 * dos outros seguem. Ordem: a conta preferida primeiro, depois a ordem dos tokens e a da Meta. Conta em dois tokens: vale a do primeiro.
 */
export async function descobrirContas(o: OpcoesDaDescoberta): Promise<ResultadoDaDescoberta> {
  const porToken = await Promise.all(
    o.tokens.map(async (token, i) => {
      const cofre = new CofreEmMemoria(token);
      const graph = o.criarGraph ? o.criarGraph(token) : new ClienteGraph({ config: o.config, cofre });
      const registro: TokenDoRegistro = { posicao: i + 1, origem: i < (o.doCampo ?? o.tokens.length) ? "campo" : "pagina", ref: refDoToken(token), usuario: null, ok: false, motivo: null, contas: [], graph, cofre };
      const achadas: Array<{ id: string; arroba: string | null }> = [];
      try {
        const eu = await graph.get<{ name?: unknown }>("me", { fields: "name" });
        registro.usuario = typeof eu.name === "string" && eu.name !== "" ? eu.name : null;
        const { itens } = await graph.todas<{ id?: unknown; username?: unknown }>("me/assigned_instagram_accounts", { fields: "id,username" }, 100, MAXIMO_DE_CONTAS_POR_TOKEN);
        for (const c of itens) {
          if (typeof c.id !== "string" || !/^\d+$/.test(c.id) || achadas.some((a) => a.id === c.id)) continue;
          achadas.push({ id: c.id, arroba: typeof c.username === "string" && c.username !== "" ? c.username : null });
        }
        registro.ok = true;
        registro.contas = achadas.map((a) => a.id);
      } catch (erro) {
        registro.motivo = motivoLegivel(erro);
      }
      return { registro, achadas };
    }),
  );

  const tokens = porToken.map((p) => p.registro);
  const contas: ContaDoRegistro[] = [];
  const repetidas: ContaRepetida[] = [];
  for (const { registro, achadas } of porToken) {
    for (const a of achadas) {
      const jaTem = contas.find((c) => c.id === a.id);
      if (jaTem) {
        repetidas.push({ id: a.id, arroba: a.arroba ?? jaTem.conta.arroba, token_mantido: jaTem.indiceDoToken + 1, token_ignorado: registro.posicao });
        continue;
      }
      const dela = o.pasta ? pastaDaConta(a.id, o.pasta) : null;
      contas.push({
        id: a.id,
        conta: { arroba: a.arroba },
        indiceDoToken: registro.posicao - 1,
        graph: registro.graph,
        ...(registro.cofre ? { cofre: registro.cofre } : {}),
        ...(dela ? { caminhoPrivados: join(dela, "privados.json"), caminhoPublicacoes: join(dela, "publicacoes.json") } : {}),
      });
    }
  }
  const preferida = contas.findIndex((c) => c.id === o.preferida);
  if (preferida > 0) contas.unshift(...contas.splice(preferida, 1));
  return { contas, tokens, repetidas };
}

export type Escolha = { conta: ContaDoRegistro } | { perguntar: ContaDoRegistro[]; erro: string };

/** O que o parâmetro `conta` aponta: uma conta, várias (a pessoa escolhe) ou um erro; null se não bate com nada. */
function procurar(registro: RegistroDeContas, pedido: string): Escolha | null {
  const contas = registro.contas;
  const procurado = pedido.replace(/^@/, "").toLowerCase();
  const achada = contas.find((c) => c.id === pedido || (c.conta.arroba !== null && c.conta.arroba.toLowerCase() === procurado));
  if (achada) return { conta: achada };
  const nome = normalizar(pedido);
  const clientes = registro.tokens.filter((t) => normalizar(registro.nomeDoCliente(t)) === nome);
  if (clientes.length > 1) {
    const candidatos = clientes.map((t) => `${registro.nomeDoCliente(t)} (token ${t.posicao}: ${listaDeContas(contas.filter((c) => c.indiceDoToken === t.posicao - 1))})`);
    return { perguntar: [], erro: `O nome "${pedido}" bate com mais de um cliente: ${candidatos.join("; ")}. Diga o @ da conta. Nada foi feito.` };
  }
  const cliente = clientes[0];
  if (!cliente) return null;
  const doCliente = contas.filter((c) => c.indiceDoToken === cliente.posicao - 1);
  const nomeCliente = registro.nomeDoCliente(cliente);
  if (doCliente.length === 0) return { perguntar: [], erro: `O cliente "${nomeCliente}" não tem conta disponível agora${cliente.motivo ? `: ${cliente.motivo}` : ""}. Nada foi feito.` };
  if (doCliente.length === 1) return { conta: doCliente[0]! };
  return { perguntar: doCliente, erro: `O cliente "${nomeCliente}" tem ${doCliente.length} contas: ${listaDeContas(doCliente)}. Diga qual usar no parâmetro \`conta\` (o @ ou o ID). Nada foi feito.` };
}

/**
 * Escolhe a conta de uma chamada, sem lançar quando a pessoa pode escolher (vários candidatos). `valor` é o parâmetro `conta`: o @ (com ou
 * sem "@", sem diferenciar maiúscula), o ID ou o nome do cliente (sem diferenciar maiúscula nem acento). Com uma conta só e sem `valor`, é
 * ela. @, ID ou nome que não está no registro: refaz a descoberta uma vez (no máximo a cada 30 s) antes de recusar.
 */
export async function escolherConta(registro: RegistroDeContas, valor?: string | null): Promise<Escolha> {
  await registro.esperar();
  const falhas = () => registro.falhas();
  const textoDasFalhas = () => (falhas().length > 0 ? ` Ficaram de fora: ${falhas().join("; ")}.` : "");
  if (registro.contas.length === 0) {
    if (registro.tokens.length === 0) throw new Error(registro.erroDeLeitura ?? mensagemSemToken());
    const antes = registro.conhecidasDeAntes.length > 0 ? ` Contas de antes: ${listaDeContas(registro.conhecidasDeAntes.map((c) => ({ id: c.id, conta: { arroba: c.arroba } })))}.` : "";
    throw new Error(`Nenhuma conta do Instagram está disponível agora.${textoDasFalhas()}${antes} Confira o token no campo da extensão e reinicie o Claude Desktop.`);
  }
  const pedido = (valor ?? "").trim();
  if (pedido === "") {
    const contas = registro.contas;
    if (contas.length === 1) return { conta: contas[0]! };
    return { perguntar: [...contas], erro: `Há ${contas.length} contas conectadas: ${listaDeContas(contas)}. Diga qual usar no parâmetro \`conta\` (o @, o ID ou o nome do cliente). Nada foi feito.${textoDasFalhas()} ${FRASE_PARA_ADICIONAR_CONTA}` };
  }
  let achado = procurar(registro, pedido);
  if (!achado) {
    await registro.atualizar();
    achado = procurar(registro, pedido);
  }
  if (achado) return achado;
  const procurado = pedido.replace(/^@/, "").toLowerCase();
  const deAntes = registro.conhecidasDeAntes.find((c) => c.id === pedido || (c.arroba !== null && c.arroba.toLowerCase() === procurado));
  if (deAntes && falhas().length > 0) {
    throw new Error(`A conta ${deAntes.arroba ? `@${deAntes.arroba}` : deAntes.id} está fora agora, porque o token dela falhou: ${falhas().join("; ")}. Nada foi feito.`);
  }
  throw new Error(`Não achei a conta "${pedido}". As contas conectadas são: ${listaDeContas(registro.contas)}. Nada foi feito.${textoDasFalhas()} ${FRASE_PARA_ADICIONAR_CONTA}`);
}

/** Como `escolherConta`, mas sempre devolve uma conta ou lança a frase em português. */
export async function resolverConta(registro: RegistroDeContas, valor?: string | null): Promise<ContaDoRegistro> {
  const e = await escolherConta(registro, valor);
  if ("conta" in e) return e.conta;
  throw new Error(e.erro);
}

/** Os Contextos já derivados, um por conta: o mesmo objeto a cada chamada, para o estado que se guarda por Contexto (publicação em segundo plano, nomes lembrados) continuar achando o seu. */
const derivados = new WeakMap<Contexto, Map<string, { conta: ContaDoRegistro; contexto: Contexto }>>();

/**
 * O Contexto de uma chamada: o mesmo, com o cliente, o ID, o @, as pastas e a autorização da conta escolhida. Tudo o mais continua sendo o
 * Contexto geral, lido na hora (quem muda o Contexto geral depois, como o webhook, vale aqui também).
 * Num registro de uma conta só (testes e cópias sem descoberta), o Contexto já é daquela conta: devolve o próprio.
 */
export function derivarContexto(base: Contexto, c: ContaDoRegistro): Contexto {
  if (base.contas.sintetico) return base;
  let porConta = derivados.get(base);
  if (!porConta) derivados.set(base, (porConta = new Map()));
  const guardado = porConta.get(c.id);
  if (guardado) {
    guardado.conta = c;
    return guardado.contexto;
  }
  const entrada = { conta: c, contexto: undefined as unknown as Contexto };
  let configAnterior: Config | undefined;
  let configDaConta: Config | undefined;
  let autorizacoesAnterior: Contexto["autorizacoes"] | undefined;
  let autorizacoesDaConta: Contexto["autorizacoes"] | undefined;
  const sobrescritas: Record<string, () => unknown> = {
    graph: () => entrada.conta.graph,
    cofre: () => entrada.conta.cofre ?? base.cofre,
    config: () => {
      if (configAnterior !== base.config || configDaConta?.contaId !== entrada.conta.id) {
        configAnterior = base.config;
        configDaConta = { ...base.config, contaId: entrada.conta.id };
      }
      return configDaConta;
    },
    conta: () => entrada.conta.conta,
    autorizacoes: () => {
      if (autorizacoesAnterior !== base.autorizacoes) {
        autorizacoesAnterior = base.autorizacoes;
        autorizacoesDaConta = base.autorizacoes.daConta(entrada.conta.id);
      }
      return autorizacoesDaConta;
    },
    caminhoPrivados: () => entrada.conta.caminhoPrivados ?? base.caminhoPrivados,
    caminhoPublicacoes: () => entrada.conta.caminhoPublicacoes ?? base.caminhoPublicacoes,
    // Com mais de uma conta, o formulário começa dizendo em qual delas (o título já cita a conta; o corpo, não).
    prefixoDoFormulario: () => {
      if (base.contas.contas.length <= 1) return undefined;
      const cliente = base.contas.clienteDaConta(entrada.conta);
      return `No ${arrobaOuId(entrada.conta)}${cliente ? ` (${cliente})` : ""}: `;
    },
  };
  entrada.contexto = new Proxy(base, {
    get: (alvo, propriedade, receptor) => (typeof propriedade === "string" && propriedade in sobrescritas ? sobrescritas[propriedade]!() : Reflect.get(alvo, propriedade, receptor)),
  });
  porConta.set(c.id, entrada);
  return entrada.contexto;
}

export async function contextoDaConta(base: Contexto, valor?: string | null): Promise<Contexto> {
  return derivarContexto(base, await resolverConta(base.contas, valor));
}

export const FRASE_SO_A_PRIMEIRA = (arroba: string): string => `Respostas automáticas e eventos ainda funcionam só com ${arroba}. As outras contas chegam numa próxima versão.`;

/**
 * Regras de resposta automática e eventos (o Worker da etapa 1 serve uma conta só): valem só para a primeira conta da lista.
 * Sem `conta`, é a primeira; com outra, recusa com a frase.
 */
export async function contextoDaPrimeiraConta(base: Contexto, valor?: string | null): Promise<Contexto> {
  await base.contas.esperar();
  const primeira = base.contas.primeira();
  const pedido = (valor ?? "").trim();
  if (pedido === "" || !primeira) return contextoDaConta(base, primeira ? primeira.id : pedido);
  const doPedido = await resolverConta(base.contas, pedido);
  if (doPedido.id !== primeira.id) throw new Error(FRASE_SO_A_PRIMEIRA(arrobaOuId(primeira)));
  return derivarContexto(base, doPedido);
}

// ---- dados guardados por conta ----

/**
 * Decide para qual conta vão os arquivos de antes da 0.10.0 (publicacoes.json e privados.json, que eram de uma conta só): a que estava
 * configurada (IG_ACCOUNT_ID ou o conta_id salvo) e, sem ela, a primeira descoberta. Configurada mas fora da lista (o token dela falhou):
 * null, e nada se move (a próxima partida tenta de novo).
 */
export function contaDosArquivosAntigos(configurada: string | null, contas: readonly { id: string }[]): string | null {
  if (contas.length === 0) return null;
  if (configurada !== null && configurada !== "") return contas.some((c) => c.id === configurada) ? configurada : null;
  return contas[0]!.id;
}

/** Move publicacoes.json e privados.json da pasta de dados para `contas/<id>/`. Só move o que existe e não foi movido. Devolve os nomes movidos. */
export function moverArquivosParaConta(pasta: string, contaId: string): string[] {
  const movidos: string[] = [];
  for (const nome of ["publicacoes.json", "privados.json"]) {
    const de = join(pasta, nome);
    const para = join(pastaDaConta(contaId, pasta), nome);
    if (!existsSync(de) || existsSync(para)) continue;
    mkdirSync(dirname(para), { recursive: true, mode: 0o700 });
    renameSync(de, para);
    movidos.push(nome);
  }
  return movidos;
}

/**
 * Depois de achar as contas: move os arquivos de antes para a pasta da conta certa. Sem nenhuma conta achada (a descoberta falhou), não move
 * nada e a próxima partida tenta de novo. Devolve a conta de destino e os nomes movidos.
 */
export function migrarArquivosDeAntes(contas: readonly { id: string }[], configurada: string | null, pasta: string): { conta: string | null; movidos: string[] } {
  const conta = contaDosArquivosAntigos(configurada, contas);
  return { conta, movidos: conta === null ? [] : moverArquivosParaConta(pasta, conta) };
}

/**
 * A descoberta que a partida, a página de contas e a conferência de `contas_versao` rodam: relê os tokens do campo (cofre) e da página
 * (armazém) a cada vez, então o que a página gravou vale na hora, sem reiniciar.
 */
export function descobertaDoContexto(ctx: Contexto, pasta: string | null): () => Promise<ResultadoDaDescoberta> {
  return async () => {
    const { tokens, doCampo } = await lerListaDeTokens(ctx.cofre, ctx.armazemDeExtras);
    const achado = await descobrirContas({ config: ctx.config, tokens, doCampo, preferida: ctx.config.contaId || null, pasta });
    return { ...achado, clientes: lerClientes(ctx.caminhoConfiguracao) };
  };
}
