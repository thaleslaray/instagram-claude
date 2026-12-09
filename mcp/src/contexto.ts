// Estado compartilhado por todas as instâncias do servidor (fica no escopo do módulo,
// fora do createServer): configuração, cliente da Graph e o @ da conta.

import { mensagemSemToken, type Cofre } from "./cofre.ts";
import type { Config } from "./config.ts";
import { RegistroDeContas } from "./contas.ts";
import { Autorizacoes, CAMINHO_AUTORIZACAO_PADRAO, ComentariosVistos, ConversasVistas } from "./autorizacao.ts";
import { Pedidos } from "./confirmacao.ts";
import { criarContadorPorHora, criarEspacador, criarEspacadorDeComentario, criarEspacadorDeEnvio, criarEspacadorDeEnvioDeMidia, type ContadorPorHora, type Espacador } from "./espacador.ts";
import { ErroGraph } from "./erros.ts";
import { TokenAusente, type ClienteGraph } from "./graph.ts";
import type { Hospedagem } from "./hospedagem.ts";
import type { ConferidorDeImagem } from "./imagem-do-cartao.ts";
import { log as logar } from "./log.ts";
import { CAMINHO_PUBLICACOES_PADRAO } from "./contagem-publicacoes.ts";
import { CAMINHO_PRIVADOS_PADRAO } from "./privados.ts";
import type { PaginaDeContas } from "./pagina-de-contas.ts";
import { ArmazemDeExtrasEmMemoria, type ArmazemDeExtras } from "./tokens-extras.ts";
import { CAMINHO_EVENTOS_PADRAO, type WebhookDoContexto } from "./webhook-fila.ts";
import { RegistroAcoes } from "./registro-acoes.ts";
import { limpar } from "./segredos.ts";
import { CAMINHO_CONFIGURACAO_PADRAO, type ResultadoSincronia } from "./sincronia.ts";
import { executarReal, type Executor } from "./sistema.ts";

export interface Contexto {
  config: Config;
  /**
   * 0.10.0: o cliente da Graph da PRIMEIRA conta. As ferramentas não o usam direto: cada chamada recebe um Contexto derivado, com o
   * cliente do token da conta escolhida (`contextoDaConta`, em contas.ts).
   */
  graph: ClienteGraph;
  /** O cofre do token. Só o estado o lê, para saber se há token cadastrado; o valor nunca sai dele. */
  cofre: Cofre;
  conta: {
    /** @ da conta, conferido na partida ou no primeiro ig_conta. */
    arroba: string | null;
  };
  /** 0.10.0: as contas descobertas na partida (uma por IG ID), os tokens e o que falhou. */
  contas: RegistroDeContas;
  /** 0.10.0: com mais de uma conta, o Contexto da chamada leva "No @conta: ", que abre o corpo de todo formulário. */
  prefixoDoFormulario?: string;
  /** 0.10.0: os tokens que a página de contas adicionou (item separado do cofre; em memória nos testes). */
  armazemDeExtras: ArmazemDeExtras;
  /** 0.10.0: configuracao.json (IG ID, lista de contas, `contas_versao`). Os testes passam uma pasta temporária. */
  caminhoConfiguracao: string;
  /** 0.10.0: o relógio (ms) do painel e do que depende do "agora". Ausente: `Date.now`. Os testes passam um falso. */
  agora?: () => number;
  /** 0.10.0: a página de contas, enquanto estiver aberta (uma só por vez). */
  paginaDeContas: PaginaDeContas | null;
  /** Troca o relógio da página de contas (testes): agenda a função e devolve como cancelar. */
  agendar?: (fazer: () => void, ms: number) => () => void;
  /** Hospedagem de foto do computador no Uploadcare; null quando falta a chave pública (opcional). */
  hospedagem: Hospedagem | null;
  /** 0.10.0: confere que a imagem de um cartão abre (HEAD) antes do formulário. Ausente: o pedido de verdade. Os testes passam um falso. */
  conferirImagem?: ConferidorDeImagem;
  /** 0.10.0: abre um endereço no navegador do dono (a prévia visual). Ausente: o comando do sistema (`open`). Os testes passam um falso. */
  abrirNavegador?: (url: string) => Promise<boolean>;
  /** LEITURA: espaça em 500 ms as chamadas da Conversations API (limite de 2 por segundo). */
  espacador: Espacador;
  /** ENVIO: espaça em 100 ms os POST em /messages (Send API, texto e reação: até 100 por segundo). */
  espacadorEnvio: Espacador;
  /** ENVIO DE MÍDIA por DM: espaça em 200 ms (áudio e vídeo: até 10 por segundo). */
  espacadorEnvioMidia: Espacador;
  /** ENVIO de resposta pública a comentário na autorização em massa (0.7.0): espaça em 200 ms. */
  espacadorComentarios: Espacador;
  /** Respostas no privado na última hora (a Meta aceita 750; o servidor recusa passando de 700). */
  privadosPorHora: ContadorPorHora;
  /** Pedidos pendentes de confirmação (ficha 03), compartilhados entre as instâncias do servidor. */
  pedidos: Pedidos;
  /** Registro local de ações (acoes.jsonl). */
  registro: RegistroAcoes;
  /** 0.8.0: a autorização em massa de respostas (DMs e comentários), uma ativa por vez, guardada num arquivo do usuário (autorizacao.json). */
  autorizacoes: Autorizacoes;
  /** 0.6.0: conversa e hora da última mensagem de quem a listagem `sem_resposta` já viu (só em memória). */
  conversasVistas: ConversasVistas;
  /** 0.7.0: o que `ig_listar_comentarios` viu de cada comentário: autor, publicação, se está oculto e se a conta já respondeu (só em memória). */
  comentariosVistos: ComentariosVistos;
  /** Comentários já respondidos no privado (privados.json, ficha 07). */
  caminhoPrivados: string;
  /** Contagem local das publicações das últimas 24 h (publicacoes.json). */
  caminhoPublicacoes: string;
  /** 0.11.0: o cursor do que `ig_eventos_recebidos` já entregou (eventos-cursor.json). */
  caminhoEventos: string;
  /** 0.11.0: como achar o webhook com fila (endereço e token). Ausente: a ferramenta diz como ligar. Só o stdio e os testes o definem. */
  webhook?: WebhookDoContexto;
  /** Roda comandos do sistema (a janela do Mac de reserva). Os testes trocam por um falso. */
  executar: Executor;
  /** 0.8.1: só na cópia da extensão, a gravação do token do campo no cofre do computador (ver sincronia.ts). Ausente nas outras cópias e nos testes. */
  sincronia?: Promise<ResultadoSincronia | null>;
}

export interface OpcoesContexto {
  /** Tokens adicionados pela página de contas (padrão: em memória; a instalação de verdade usa o cofre do sistema). */
  armazemDeExtras?: ArmazemDeExtras;
  /** Caminho do configuracao.json (padrão: pasta de dados do usuário). */
  caminhoConfiguracao?: string;
  /** Relógio da página de contas (testes). */
  agendar?: (fazer: () => void, ms: number) => () => void;
  /** Caminho do acoes.jsonl (padrão: ~/Library/Logs/instagram-mcp/acoes.jsonl). */
  caminhoRegistro?: string;
  executar?: Executor;
  /** Caminho do privados.json (padrão: ~/Library/Application Support/instagram-mcp/privados.json). */
  caminhoPrivados?: string;
  /** Caminho do publicacoes.json (padrão: ~/Library/Application Support/instagram-mcp/publicacoes.json). */
  caminhoPublicacoes?: string;
  /** Caminho do autorizacao.json (padrão: ~/Library/Application Support/instagram-mcp/autorizacao.json). Os testes passam uma pasta temporária. */
  caminhoAutorizacao?: string;
  /** Caminho do eventos-cursor.json (padrão: pasta de dados do usuário). Os testes passam uma pasta temporária. */
  caminhoEventos?: string;
  /** O webhook com fila (endereço e token). */
  webhook?: WebhookDoContexto;
  /** Relógio dos pedidos (testes de validade). */
  agora?: () => number;
  /** 0.10.0: troca a conferência de imagem do cartão (padrão: um HEAD de verdade). */
  conferirImagem?: ConferidorDeImagem;
  /** 0.10.0: troca a abertura do navegador da prévia visual (padrão: o comando do sistema). */
  abrirNavegador?: (url: string) => Promise<boolean>;
  /** Troca o espaçador de envio (padrão 100 ms; os testes passam um falso). */
  espacadorEnvio?: Espacador;
  /** Troca o espaçador de envio de mídia (padrão 200 ms). */
  espacadorEnvioMidia?: Espacador;
  /** Troca o espaçador da resposta pública a comentário na autorização em massa (padrão 200 ms). */
  espacadorComentarios?: Espacador;
  /** Troca o contador de respostas no privado por hora (padrão 700). */
  privadosPorHora?: ContadorPorHora;
}

export function criarContexto(
  config: Config,
  graph: ClienteGraph,
  cofre: Cofre,
  hospedagem: Hospedagem | null = null,
  espacador: Espacador = criarEspacador(),
  opcoes: OpcoesContexto = {},
): Contexto {
  const registro = new RegistroAcoes(opcoes.caminhoRegistro);
  const conta = { arroba: null as string | null };
  // Por padrão, uma conta só: a do config e o cliente que veio. A partida de verdade troca por `contas.descobrir` (stdio.ts).
  const contas = RegistroDeContas.unica(config.contaId, graph, conta, opcoes.agora);
  // A conta padrão da autorização (a de quem chama sem dizer qual) é sempre a primeira do registro de agora.
  let ctx!: Contexto;
  ctx = {
    config,
    graph,
    cofre,
    conta,
    contas,
    armazemDeExtras: opcoes.armazemDeExtras ?? new ArmazemDeExtrasEmMemoria(),
    caminhoConfiguracao: opcoes.caminhoConfiguracao ?? CAMINHO_CONFIGURACAO_PADRAO,
    paginaDeContas: null,
    ...(opcoes.agendar ? { agendar: opcoes.agendar } : {}),
    ...(opcoes.agora ? { agora: opcoes.agora } : {}),
    ...(opcoes.conferirImagem ? { conferirImagem: opcoes.conferirImagem } : {}),
    ...(opcoes.abrirNavegador ? { abrirNavegador: opcoes.abrirNavegador } : {}),
    hospedagem,
    espacador,
    espacadorEnvio: opcoes.espacadorEnvio ?? criarEspacadorDeEnvio(),
    espacadorEnvioMidia: opcoes.espacadorEnvioMidia ?? criarEspacadorDeEnvioDeMidia(),
    espacadorComentarios: opcoes.espacadorComentarios ?? criarEspacadorDeComentario(),
    privadosPorHora: opcoes.privadosPorHora ?? criarContadorPorHora(),
    pedidos: new Pedidos(registro, opcoes.agora),
    registro,
    autorizacoes: new Autorizacoes(registro, opcoes.caminhoAutorizacao ?? CAMINHO_AUTORIZACAO_PADRAO, opcoes.agora, () => ctx.contas.primeira()?.id ?? null),
    conversasVistas: new ConversasVistas(opcoes.agora),
    comentariosVistos: new ComentariosVistos(opcoes.agora),
    caminhoPrivados: opcoes.caminhoPrivados ?? CAMINHO_PRIVADOS_PADRAO,
    caminhoPublicacoes: opcoes.caminhoPublicacoes ?? CAMINHO_PUBLICACOES_PADRAO,
    caminhoEventos: opcoes.caminhoEventos ?? CAMINHO_EVENTOS_PADRAO,
    ...(opcoes.webhook ? { webhook: opcoes.webhook } : {}),
    executar: opcoes.executar ?? executarReal,
  };
  return ctx;
}

export type ResultadoPartida =
  | { estado: "ok"; arroba: string }
  | { estado: "sem_token" }
  | { estado: "erro"; mensagem: string };

/**
 * Partida. Com a descoberta ligada (a instalação de verdade), espera as contas e diz quantas ficaram; sem ela (um registro de uma conta,
 * como nos testes), confere `GET /{ig}?fields=id,username` e guarda o @, como sempre.
 * Nunca derruba o servidor: sem token ou com erro, as ferramentas explicam o problema na hora.
 */
export async function partida(ctx: Contexto, log: (linha: string) => void = logar): Promise<ResultadoPartida> {
  if (!ctx.contas.sintetico) return partidaComDescoberta(ctx, log);
  try {
    const conta = await ctx.graph.get<{ id?: string; username?: string }>(ctx.config.contaId, { fields: "id,username" });
    if (conta.id !== ctx.config.contaId) {
      const mensagem = `A Meta devolveu o ID ${conta.id ?? "(vazio)"} para IG_ACCOUNT_ID=${ctx.config.contaId}. Confira a configuração.`;
      log(`[instagram-mcp] ${mensagem}`);
      return { estado: "erro", mensagem };
    }
    ctx.conta.arroba = conta.username ?? null;
    log(`[instagram-mcp] conta conferida: @${conta.username ?? "?"} (Graph ${ctx.config.graphVersao})`);
    return conta.username ? { estado: "ok", arroba: conta.username } : { estado: "erro", mensagem: "A Meta não devolveu o username." };
  } catch (erro) {
    if (erro instanceof TokenAusente) {
      log(`[instagram-mcp] ${erro.message}`);
      return { estado: "sem_token" };
    }
    const mensagem = limpar(erro instanceof ErroGraph || erro instanceof Error ? erro.message : String(erro));
    log(`[instagram-mcp] partida sem conferir a conta: ${mensagem}`);
    return { estado: "erro", mensagem };
  }
}

async function partidaComDescoberta(ctx: Contexto, log: (linha: string) => void): Promise<ResultadoPartida> {
  await ctx.contas.esperar();
  const { contas, tokens } = ctx.contas;
  if (tokens.length === 0) {
    const erro = ctx.contas.erroDeLeitura;
    log(`[instagram-mcp] ${erro ?? mensagemSemToken()}`);
    return erro ? { estado: "erro", mensagem: erro } : { estado: "sem_token" };
  }
  for (const falha of ctx.contas.falhas()) log(`[instagram-mcp] ${falha}`);
  for (const r of ctx.contas.repetidas) log(`[instagram-mcp] a conta ${r.arroba ? `@${r.arroba}` : r.id} aparece nos tokens ${r.token_mantido} e ${r.token_ignorado}: vale o token ${r.token_mantido}.`);
  if (contas.length === 0) return { estado: "erro", mensagem: ctx.contas.falhas().join("; ") || "Nenhuma conta do Instagram foi encontrada." };
  log(`[instagram-mcp] ${contas.length === 1 ? "conta conferida" : `${contas.length} contas conferidas`}: ${contas.map((c) => `@${c.conta.arroba ?? "?"}`).join(", ")} (Graph ${ctx.config.graphVersao})`);
  const primeira = contas[0]!;
  return primeira.conta.arroba ? { estado: "ok", arroba: primeira.conta.arroba } : { estado: "erro", mensagem: "A Meta não devolveu o username." };
}
