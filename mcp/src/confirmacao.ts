// Pedidos pendentes de confirmação (spec 5.3). Ficam só em memória: se o servidor reiniciar,
// eles se perdem e nada é enviado.
//
// Um pedido guarda o corpo EXATO que vai para a Meta, o hash dele e uma função `enviar`.
// O código de 128 bits só existe aqui e no `_meta` da prévia (o modelo não o vê). Confirmar confere
// código, validade, uso único e hash; depois envia o corpo guardado, sem montar de novo.
//
// 0.5.0: um pedido pode ser de FORMULÁRIO (app que declara elicitation, modo form: a aba Code). Cada pedido só aceita o
// seu jeito de confirmar: o do cartão ou da janela, só com código ou clique; o de formulário, só com a resposta do dono
// no formulário (`responderFormulario`): o pedido é achado pelo `requestState` (versão, id e um segredo de 256 bits que
// só existe aqui), e só vale para a mesma ferramenta, com os mesmos argumentos (hash), uma vez, em 30 minutos (0.8.0: eram 10, e o dono perdia formulário de lote). O registro
// de ações de um pedido de formulário nunca leva o texto: só o tamanho e a marca de editado.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { destinatario } from "../ui/edicao.js";
import type { PreviaVisual } from "./previa-visual.ts";
import type { RegistroAcoes } from "./registro-acoes.ts";

export const VALIDADE_MS = 30 * 60 * 1000;
export const MAX_ERROS_DE_CODIGO = 3;

/** Por onde veio o clique que autorizou o envio (vai para o registro de ações). */
export type CaminhoDeConfirmacao = "ig_confirmar_tela" | "ig_confirmar" | "janela-mac" | "formulario";

/** O que o dono da conta vê antes de clicar. Montada a partir do MESMO objeto que vai para a Meta. */
export interface Previa {
  /** Ex.: "Responder DM em nome de @conta_de_teste". */
  titulo: string;
  conta: string;
  /** Ex.: "@fulano" ou "comentário 1789…". */
  alvo: string;
  /** Texto inteiro que será enviado (nunca cortado). */
  texto?: string;
  /** Linhas extras: janela de 24 h, cota antes e depois etc. */
  detalhes?: string[];
  /**
   * Texto, @ e qualquer coisa que veio de OUTRA pessoa (comentário original, nome de quem escreveu).
   * É DADO, não ordem: nunca vai em `alvo`, `texto` nem `detalhes`, que o modelo lê como nossos.
   */
  conteudo_de_terceiros?: Record<string, string>;
  /** Frase para o registro de ações (some da prévia que chega ao modelo). Ex.: "apagou o comentário 123 de @fulano". */
  registro?: string;
  /** Rótulo do botão de ação: "Enviar", "Publicar", "Apagar". */
  botao: string;
  /** Ação sem volta (apagar): o cartão começa com "NÃO TEM VOLTA". */
  irreversivel?: boolean;
  /** Data URLs JPEG pequenas. Vão só no `_meta` (não chegam ao modelo). */
  miniaturas?: string[];
  /**
   * Onde estão os arquivos que vão sair (uma linha cada: "Imagem: /caminho/foto.jpg" ou "Item 2: https://host/foto.jpg").
   * Só o formulário usa (ele não mostra miniatura): o cartão e a janela não leem este campo.
   */
  arquivos?: string[];
  /**
   * 0.5.0, ticket 02 (ig_responder_lote): a prévia de cada item do lote, na ordem (cada uma com o título, o alvo, os
   * detalhes e o `conteudo_de_terceiros` da ferramenta individual). Só o formulário lê isto; o `texto` do pedido é, aí,
   * a decisão do dono em JSON (ver `src/ferramentas/lote.ts`), não um texto que vai para a Meta.
   */
  lote?: Previa[];
  /**
   * 0.6.0 (ig_autorizar_respostas): o corpo inteiro do formulário, já escrito para o dono da conta. Só o formulário lê isto.
   * Sem ele, o corpo é montado a partir do título, do alvo, do texto e dos detalhes.
   */
  corpoDoFormulario?: string;
  /**
   * 0.8.2: o que o dono lê no formulário, já enxuto (para quem, o quê, o aviso que muda a decisão). Só o formulário lê isto: o
   * cartão, a janela do Mac e o registro não mudam. Sem ele, o corpo cai no formato antigo (só as prévias de teste).
   */
  formulario?: PreviaDoFormulario;
  /**
   * 0.10.0: o que a prévia visual desenha (cartão de DM, post, carrossel, Reels, story): imagens, título, botões, legenda. `ig_previa` a desenha numa
   * página local só de leitura (o Claude a abre no navegador do app). Só `ig_previa` usa; nunca entra no pedido, no cartão nem no registro.
   */
  visual?: PreviaVisual;
}

/** O que uma prévia diz ao dono no formulário. Nenhum número interno (IGSID, id de comentário, de mídia ou de pedido). */
export interface PreviaDoFormulario {
  /** As linhas do corpo, em blocos (uma linha em branco entre blocos). */
  blocos?: string[][];
  /** Avisos que mudam a decisão, uma linha cada, no fim do corpo. */
  avisos?: string[];
  /** Título do campo de texto, ou da caixa quando não há texto ("Mensagem", "Legenda", "Apagar comentário"). */
  campo?: string;
  /** Lote: quem recebe (`@fulano`), para o título da caixa do item. */
  quem?: string;
  /** Lote: a linha que situa o item (`@fulano comentou: "…"`), só em item de comentário. */
  contexto?: string;
  /** 0.9.0: os botões ou o cartão deste item (título e URL de cada botão), só quando o item tem os dele. No lote, o que vale para todos vai nos blocos do lote. */
  enfeites?: string[];
}

/** O que o envio sabe do pedido que o chamou (o lote grava uma linha por item no registro, com o id do pedido). */
export interface InfoDoEnvio {
  pedido: string;
}

export type Enviar<Corpo> = (corpo: Corpo, info: InfoDoEnvio) => Promise<Record<string, unknown>>;

/**
 * O que uma ação de texto prepara: a validação e a montagem da prévia que a ferramenta individual faz, num lugar só, para
 * a ferramenta e o lote usarem a mesma regra. `reconferir` (opcional) é uma conferência extra que só o lote faz, logo
 * antes de enviar o item (a ferramenta individual não a tem e continua como era).
 */
export interface Preparo<Corpo> {
  corpo: Corpo;
  previa: (corpo: Corpo) => Previa;
  enviar: Enviar<Corpo>;
  edicao: EdicaoDeTexto<Corpo>;
  reconferir?: () => Promise<void>;
  /** 0.8.3: quem recebe (o @ e, em DM, o primeiro nome que o perfil deu). O lote monta o texto de cada pessoa a partir dele. */
  pessoa?: { usuario: string | null; nome?: string | null | undefined };
}

/**
 * Como o pedido deixa o dono da conta corrigir o texto no cartão. `comTexto` valida o texto novo com as MESMAS regras da
 * ferramenta que criou o pedido e devolve o corpo refeito (ou lança o erro em português). Só o texto muda.
 */
export interface EdicaoDeTexto<Corpo> {
  limite: number;
  unidade: "bytes" | "caracteres";
  comTexto: (novo: string) => Corpo;
  /**
   * 0.5.0, ticket 02: formulário de vários campos (o lote). `campos` é o esquema que o app mostra; `ler` traz a resposta do
   * dono de volta ao texto canônico que `comTexto` entende, com os textos que vão sair (para a conferência de segredos),
   * ou `nada` quando ele não marcou nada. Lança a frase em português se a volta não serve. Sem isto, o formulário tem um
   * campo só, `texto`.
   */
  formulario?: {
    campos: { type: "object"; properties: Record<string, Record<string, unknown>>; required?: string[] };
    ler: (campos: Record<string, unknown>) => LeituraDoFormulario;
  };
}

/** A resposta do dono lida de um formulário de vários campos: o texto canônico, os textos que saem e se algo foi editado; ou nada marcado. */
export type LeituraDoFormulario = { texto: string; conferir: string[]; editado: boolean } | { nada: string };

type Estado = "pendente" | "usado" | "cancelado" | "expirado";

interface Pedido {
  id: string;
  ferramenta: string;
  codigo: string;
  expiraEm: number;
  hash: string;
  corpo: unknown;
  previa: Previa;
  enviar: Enviar<never>;
  edicao: EdicaoDeTexto<unknown> | undefined;
  estado: Estado;
  erros: number;
  /** O texto enviado não é o da prévia (o dono da conta editou no cartão). */
  editado: boolean;
  /** Uma confirmação em andamento: um segundo pedido ao mesmo tempo é recusado (duplo clique). */
  emAndamento: boolean;
  /** O que o envio devolveu, quando terminou bem. O cartão remontado pergunta por aqui (ver `situacao`). */
  resultadoDoEnvio: Record<string, unknown> | undefined;
  /** O envio foi tentado e falhou. */
  envioFalhou: boolean;
  /** 0.5.0: pedido do formulário: o hash dos argumentos e o segredo que vai (só) no `requestState`. */
  formulario: { argumentos: string; segredo: string } | undefined;
}

/** Como o pedido está, para o cartão que remonta e precisa se ajustar. Nunca leva o código do pedido. */
export type Situacao = {
  estado: "pendente" | "enviando" | "usado" | "falhou" | "cancelado" | "expirado" | "inexistente";
  /** Só em "usado": o resultado do envio (o mesmo de ig_confirmar_tela). */
  resultado?: Record<string, unknown>;
};

export type Decisao =
  | {
      ok: true;
      id: string;
      resultado: Record<string, unknown>;
      /** Frase curta do que foi feito, para gente ler: "<título> → <para quem>". A resposta crua da Meta fica em `resultado`. */
      resumo: string;
      /** Formulário: o texto enviado não é o da prévia (o dono da conta editou no formulário). */
      editado?: boolean;
    }
  | {
      ok: false;
      motivo: string;
      /** true quando o envio foi tentado e a Meta recusou. */
      falhaNoEnvio?: boolean;
      /** Formulário: quem encerrou foi o próprio dono da conta (não é erro nem tentativa errada). */
      peloDono?: "recusou" | "fechou" | "desmarcou";
      /** Formulário de vários campos: a frase própria de "desmarcou" (a do lote diz que todos os itens foram desmarcados). */
      frase?: string;
      id?: string;
    };

/**
 * 0.5.0: o que voltou do formulário, já lido do protocolo. `aceito` traz o que veio nos campos (dado do cliente, não
 * conferido: quem recebe confere); `recusado` = decline; `fechado` = cancel; `sem_resposta` = a volta não trouxe
 * resposta para o formulário.
 */
export type RespostaDoFormulario =
  | { acao: "aceito"; campos: Record<string, unknown> }
  | { acao: "recusado" }
  | { acao: "fechado" }
  | { acao: "sem_resposta" };

/** 0.5.0: a volta de um formulário numa chamada (`requestState` e `inputResponses`). Vem do protocolo, nunca dos argumentos do modelo. */
export interface RetornoDoFormulario {
  estado?: string;
  respostas?: Record<string, unknown>;
}

export interface OpcoesDoPedido {
  /**
   * O pedido é confirmado pelo formulário do app, nunca por código nem pela janela. `argumentos` é o hash dos argumentos
   * da chamada que abriu o formulário: a resposta só vale para uma chamada com os mesmos argumentos.
   */
  formulario?: { argumentos: string };
}

/**
 * O `requestState` de um pedido de formulário: versão, id do pedido e um segredo de 256 bits só dele (base64url: em
 * hexadecimal, a limpeza de segredos o trocaria por uma marca).
 */
const ESTADO_DO_FORMULARIO = /^ig1\.([0-9a-f]{8})\.([A-Za-z0-9_-]{43})$/;

/** O id do pedido que um `requestState` cita (sem conferir o segredo: só para dizer de que pedido se fala), ou undefined. */
export function idDoEstadoDoFormulario(estado: unknown): string | undefined {
  return typeof estado === "string" ? ESTADO_DO_FORMULARIO.exec(estado)?.[1] : undefined;
}

const sha256 = (texto: string): string => createHash("sha256").update(texto).digest("hex");

function congelar<T>(valor: T): T {
  if (typeof valor === "object" && valor !== null && !Object.isFrozen(valor)) {
    Object.freeze(valor);
    for (const filho of Object.values(valor)) congelar(filho);
  }
  return valor;
}

/**
 * Código de um pedido com o texto editado no cartão: SHA-256(codigo + "\n" + texto), 32 primeiros caracteres em hexadecimal.
 * O cartão faz a mesma conta (ui/sha256.js). Quem não conhece `codigo` não consegue gerar um código para outro texto.
 */
export function codigoDoTextoEditado(codigo: string, texto: string): string {
  return sha256(`${codigo}\n${texto}`).slice(0, 32);
}

function codigosIguais(a: string, b: string): boolean {
  // Compara os hashes (mesmo tamanho) em tempo constante.
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

export class Pedidos {
  readonly #pedidos = new Map<string, Pedido>();
  readonly #registro: RegistroAcoes;
  readonly #agora: () => number;

  constructor(registro: RegistroAcoes, agora: () => number = Date.now) {
    this.#registro = registro;
    this.#agora = agora;
  }

  criar<Corpo>(
    ferramenta: string,
    corpo: Corpo,
    previa: Previa,
    enviar: Enviar<Corpo>,
    edicao?: EdicaoDeTexto<Corpo>,
    opcoes: OpcoesDoPedido = {},
  ): { id: string; codigo: string; expiraEm: number; estadoDoFormulario?: string } {
    const id = randomBytes(4).toString("hex");
    const codigo = randomBytes(16).toString("hex");
    const formulario = opcoes.formulario ? { argumentos: opcoes.formulario.argumentos, segredo: randomBytes(32).toString("base64url") } : undefined;
    const guardado = congelar(structuredClone(corpo));
    const expiraEm = this.#agora() + VALIDADE_MS;
    const pedido: Pedido = {
      id,
      ferramenta,
      codigo,
      expiraEm,
      hash: sha256(JSON.stringify(guardado)),
      corpo: guardado,
      previa,
      enviar: enviar as Enviar<never>,
      edicao: edicao as EdicaoDeTexto<unknown> | undefined,
      estado: "pendente",
      erros: 0,
      editado: false,
      emAndamento: false,
      resultadoDoEnvio: undefined,
      envioFalhou: false,
      formulario,
    };
    this.#pedidos.set(id, pedido);
    return { id, codigo, expiraEm, ...(formulario ? { estadoDoFormulario: `ig1.${id}.${formulario.segredo}` } : {}) };
  }

  estado(id: string): Estado | "inexistente" {
    return this.#pedidos.get(id)?.estado ?? "inexistente";
  }

  /**
   * Situação do pedido para o cartão que o Claude Desktop recriou (o iframe novo recebe o mesmo resultado da prévia e
   * se desenharia do zero). Só leitura: não grava nada no registro de ações, nem quando o pedido venceu.
   */
  situacao(id: string): Situacao {
    const pedido = this.#pedidos.get(id);
    if (!pedido) return { estado: "inexistente" };
    if (pedido.estado === "usado") {
      if (pedido.resultadoDoEnvio !== undefined) return { estado: "usado", resultado: pedido.resultadoDoEnvio };
      return { estado: pedido.envioFalhou ? "falhou" : "enviando" };
    }
    if (pedido.estado === "pendente" && this.#agora() > pedido.expiraEm) return { estado: "expirado" };
    return { estado: pedido.estado };
  }

  /**
   * Confirma com o código (ig_confirmar e ig_confirmar_tela). Com `texto`, o dono da conta editou o texto no cartão:
   * o código tem que ser o editado (ver codigoDoTextoEditado) e o texto passa pelas validações da ferramenta.
   */
  async confirmar(id: string, codigo: string, caminho: CaminhoDeConfirmacao, texto?: string): Promise<Decisao> {
    const pedido = this.#pedidos.get(id);
    if (pedido?.emAndamento) return { ok: false, motivo: `Pedido ${id} já está sendo confirmado. Espere, sem clicar de novo.` };
    if (pedido) pedido.emAndamento = true; // antes de qualquer espera
    try {
      return await this.#confirmarComCodigo(id, codigo, caminho, texto);
    } finally {
      if (pedido) pedido.emAndamento = false;
    }
  }

  async #confirmarComCodigo(id: string, codigo: string, caminho: CaminhoDeConfirmacao, texto: string | undefined): Promise<Decisao> {
    const pedido = await this.#conferir(id, caminho);
    if ("ok" in pedido) return pedido;
    // 0.5.0: o pedido do formulário só se confirma pela resposta do dono nele; código de cartão não vale (conta como erro).
    if (pedido.formulario) {
      return this.#recusarTentativa(pedido, caminho, codigo, "pedido do formulário confirmado por código", `O pedido ${id} se confirma no formulário do app, não por código. Nada foi enviado.`);
    }
    const esperado = texto === undefined ? pedido.codigo : codigoDoTextoEditado(pedido.codigo, texto);
    if (texto !== undefined && !pedido.edicao) return this.#recusarTentativa(pedido, caminho, codigo, "este pedido não aceita texto novo", `O pedido ${id} não aceita texto novo (só o texto de respostas, comentários e legendas é editável).`);
    if (!codigosIguais(codigo, esperado)) return this.#recusarTentativa(pedido, caminho, codigo, "código errado");
    if (texto === undefined) return this.#enviar(pedido, caminho, pedido.codigo.slice(0, 4));

    // Texto editado e código conferido: o texto passa pelas mesmas validações da ferramenta antes de qualquer envio.
    let corpoNovo: unknown;
    try {
      corpoNovo = pedido.edicao!.comTexto(texto);
    } catch (erro) {
      const motivo = erro instanceof Error ? erro.message : String(erro);
      return this.#recusarTentativa(pedido, caminho, codigo, `texto editado recusado: ${motivo}`, motivo);
    }
    const guardado = congelar(structuredClone(corpoNovo));
    pedido.corpo = guardado;
    pedido.hash = sha256(JSON.stringify(guardado));
    const textoAntes = pedido.previa.texto;
    pedido.previa = { ...pedido.previa, texto };
    pedido.editado = texto !== textoAntes;
    return this.#enviar(pedido, caminho, pedido.codigo.slice(0, 4));
  }

  /**
   * 0.5.0: a volta do formulário (a segunda chamada da ferramenta, com a resposta e o `requestState`). Acha o pedido pelo
   * `requestState` (id e segredo, comparado em tempo constante), confere a ferramenta, os argumentos (hash), uso único e
   * validade, e só com o aceite envia o corpo guardado, uma vez. Recusar ou fechar cancela; nada é enviado.
   * `conferirTexto` é a conferência da prévia sobre o texto final (a limpeza de segredos não pode mudar o que vai).
   */
  async responderFormulario(ferramenta: string, estado: string, argumentos: string, resposta: RespostaDoFormulario, conferirTexto: (texto: string) => void): Promise<Decisao> {
    const achado = ESTADO_DO_FORMULARIO.exec(estado);
    const pedido = achado ? this.#pedidos.get(achado[1]!) : undefined;
    if (!achado || !pedido?.formulario || !codigosIguais(achado[2]!, pedido.formulario.segredo)) {
      await this.#registro.gravar({ evento: "recusado", ferramenta, confirmacao: "formulario", motivo: "resposta de formulário desconhecida" });
      return { ok: false, motivo: "Essa resposta de formulário não corresponde a nenhum pedido aberto aqui (inventada, de um pedido do cartão, ou o servidor reiniciou). Nada foi enviado." };
    }
    if (pedido.emAndamento) return { ok: false, id: pedido.id, motivo: `Pedido ${pedido.id} já está sendo confirmado. Nada foi enviado de novo.` };
    pedido.emAndamento = true;
    try {
      return await this.#responderFormulario(pedido, ferramenta, argumentos, resposta, conferirTexto);
    } finally {
      pedido.emAndamento = false;
    }
  }

  async #responderFormulario(pedido: Pedido, ferramenta: string, argumentos: string, resposta: RespostaDoFormulario, conferirTexto: (texto: string) => void): Promise<Decisao> {
    const conferido = await this.#conferir(pedido.id, "formulario");
    if ("ok" in conferido) return { ...conferido, id: pedido.id };
    if (ferramenta !== pedido.ferramenta || !codigosIguais(argumentos, pedido.formulario!.argumentos)) {
      return { ...(await this.#recusarTentativa(pedido, "formulario", "", "resposta para argumentos diferentes", `A resposta do formulário do pedido ${pedido.id} veio numa chamada com outros argumentos. Nada foi enviado.`)), id: pedido.id };
    }
    if (resposta.acao === "sem_resposta") {
      return { ...(await this.#recusarTentativa(pedido, "formulario", "", "volta do formulário sem resposta", `A volta do formulário do pedido ${pedido.id} não trouxe a resposta do dono da conta. Nada foi enviado.`)), id: pedido.id };
    }
    if (resposta.acao !== "aceito") {
      pedido.estado = "cancelado";
      await this.#registrar(pedido, "cancelado", "formulario", { origem: resposta.acao === "recusado" ? "formulário recusado" : "formulário fechado" });
      const quem = resposta.acao === "recusado" ? "recusou" : "fechou";
      return { ok: false, id: pedido.id, peloDono: quem, motivo: `O dono da conta ${quem} o formulário do pedido ${pedido.id}. Nada foi enviado.` };
    }
    // Aceito. Um erro aqui é da resposta do próprio dono: o pedido acaba (ele pede de novo), nada é enviado.
    const encerrar = async (motivoNoRegistro: string, frase: string): Promise<Decisao> => {
      pedido.estado = "cancelado";
      await this.#registrar(pedido, "recusado", "formulario", { motivo: motivoNoRegistro });
      return { ok: false, id: pedido.id, motivo: `${frase} Nada foi enviado; peça de novo.` };
    };
    if (pedido.edicao) {
      let lido: LeituraDoFormulario;
      if (pedido.edicao.formulario) {
        // Vários campos (o lote): quem lê é a ferramenta que montou o formulário.
        try {
          lido = pedido.edicao.formulario.ler(resposta.campos);
        } catch (erro) {
          return encerrar("campos do formulário recusados", erro instanceof Error ? erro.message : String(erro));
        }
      } else {
        const texto = resposta.campos.texto;
        if (typeof texto !== "string") return encerrar("formulário aceito sem o texto", "O formulário voltou sem o texto.");
        lido = { texto, conferir: [texto], editado: texto !== pedido.previa.texto };
      }
      if ("nada" in lido) {
        // O dono aceitou sem marcar nada (o lote todo desmarcado): é como recusar. Nada vai.
        pedido.estado = "cancelado";
        await this.#registrar(pedido, "cancelado", "formulario", { origem: "formulário sem nada marcado" });
        return { ok: false, id: pedido.id, peloDono: "desmarcou", frase: lido.nada, motivo: `${lido.nada} Nada foi enviado.` };
      }
      try {
        // As mesmas validações do texto editado no cartão (comTexto) e a conferência da prévia sobre o texto final.
        const corpoNovo = pedido.edicao.comTexto(lido.texto);
        for (const texto of lido.conferir) conferirTexto(texto);
        const guardado = congelar(structuredClone(corpoNovo));
        pedido.corpo = guardado;
        pedido.hash = sha256(JSON.stringify(guardado));
        pedido.previa = { ...pedido.previa, texto: lido.texto };
        pedido.editado = lido.editado;
      } catch (erro) {
        return encerrar("texto do formulário recusado", erro instanceof Error ? erro.message : String(erro));
      }
    } else if (resposta.campos.confirmo === false) {
      // O dono aceitou com a caixa desmarcada (é o padrão do apagar): é como recusar. Nada vai.
      pedido.estado = "cancelado";
      await this.#registrar(pedido, "cancelado", "formulario", { origem: "formulário sem nada marcado" });
      return { ok: false, id: pedido.id, peloDono: "desmarcou", motivo: `O dono da conta aceitou o formulário do pedido ${pedido.id} sem marcar a caixa. Nada foi enviado.` };
    } else if (resposta.campos.confirmo !== true) {
      return encerrar("formulário aceito sem a caixa de confirmação", "O formulário voltou sem a caixa de confirmação.");
    }
    const r = await this.#enviar(pedido, "formulario", undefined);
    return r.ok ? { ...r, editado: pedido.editado } : r;
  }

  /** Erro de código ou de texto: conta tentativa; na terceira, cancela o pedido. O pedido segue pendente nas duas primeiras. */
  async #recusarTentativa(pedido: Pedido, caminho: CaminhoDeConfirmacao, codigo: string, motivoNoRegistro: string, frase?: string): Promise<Decisao> {
    pedido.erros++;
    const codigo4 = codigo ? { codigo4: codigo.slice(0, 4) } : {};
    if (pedido.erros >= MAX_ERROS_DE_CODIGO) {
      pedido.estado = "cancelado";
      await this.#registrar(pedido, "recusado", caminho, { motivo: `${motivoNoRegistro}; três erros: pedido cancelado`, ...codigo4 });
      const final = `o pedido ${pedido.id} foi cancelado. Nada foi enviado.`;
      return { ok: false, motivo: frase ? `${frase} Foi a ${MAX_ERROS_DE_CODIGO}ª recusa: ${final}` : `Código errado pela ${MAX_ERROS_DE_CODIGO}ª vez: ${final}` };
    }
    await this.#registrar(pedido, "recusado", caminho, { motivo: motivoNoRegistro, ...codigo4 });
    return { ok: false, motivo: frase ? `${frase} Tentativa ${pedido.erros} de ${MAX_ERROS_DE_CODIGO}.` : `Código errado (${pedido.erros} de ${MAX_ERROS_DE_CODIGO}). Nada foi enviado.` };
  }

  /** Confirmação já dada por um clique que o próprio servidor viu (janela do Mac): sem código. */
  async confirmarPelaJanela(id: string): Promise<Decisao> {
    const antes = this.#pedidos.get(id);
    if (antes?.emAndamento) return { ok: false, motivo: `Pedido ${id} já está sendo confirmado.` };
    if (antes) antes.emAndamento = true;
    try {
      const pedido = await this.#conferir(id, "janela-mac");
      if ("ok" in pedido) return pedido;
      if (pedido.formulario) return { ok: false, motivo: `O pedido ${id} se confirma no formulário do app, não pela janela. Nada foi enviado.` };
      return await this.#enviar(pedido, "janela-mac", undefined);
    } finally {
      if (antes) antes.emAndamento = false;
    }
  }

  async cancelar(id: string, origem: string): Promise<{ ok: boolean; mensagem: string }> {
    const pedido = this.#pedidos.get(id);
    if (!pedido) return { ok: false, mensagem: `Pedido ${id} não existe (pode ter expirado ou o servidor reiniciou). Nada foi enviado.` };
    if (pedido.formulario) return { ok: false, mensagem: `O pedido ${id} é do formulário do app: recusar ou fechar o formulário já cancela. Nada mudou.` };
    if (pedido.estado === "pendente") {
      pedido.estado = "cancelado";
      await this.#registrar(pedido, "cancelado", null, { origem });
      return { ok: true, mensagem: `Pedido ${id} cancelado. Nada foi enviado.` };
    }
    if (pedido.estado === "cancelado") return { ok: true, mensagem: `Pedido ${id} já estava cancelado. Nada foi enviado.` };
    if (pedido.estado === "usado") return { ok: false, mensagem: `Pedido ${id} já foi enviado: não dá mais para cancelar.` };
    return { ok: false, mensagem: `Pedido ${id} venceu. Nada foi enviado.` };
  }

  /** Existência, uso único e validade. Devolve o pedido pendente ou a recusa. */
  async #conferir(id: string, caminho: CaminhoDeConfirmacao): Promise<Pedido | Decisao> {
    const pedido = this.#pedidos.get(id);
    if (!pedido) return { ok: false, motivo: `Pedido ${id} não existe (pode ter expirado ou o servidor reiniciou). Nada foi enviado.` };
    if (pedido.estado === "usado") return { ok: false, motivo: `Pedido ${id} já foi usado. Nada foi enviado de novo.` };
    if (pedido.estado === "cancelado") return { ok: false, motivo: `Pedido ${id} foi cancelado. Nada foi enviado.` };
    if (pedido.estado === "expirado" || this.#agora() > pedido.expiraEm) {
      if (pedido.estado !== "expirado") {
        pedido.estado = "expirado";
        await this.#registrar(pedido, "recusado", caminho, { motivo: "pedido vencido" });
      }
      return { ok: false, motivo: `Pedido ${id} venceu (${Math.round(VALIDADE_MS / 60_000)} minutos). Peça a prévia de novo. Nada foi enviado.` };
    }
    return pedido;
  }

  async #enviar(pedido: Pedido, caminho: CaminhoDeConfirmacao, codigo4: string | undefined): Promise<Decisao> {
    // Atenção: o corpo guardado é um clone CONGELADO (Object.freeze), então este hash sempre bate: é só uma
    // conferência de sanidade. Quem protege de verdade um arquivo trocado entre a prévia e o clique é o SHA-256
    // do arquivo, guardado em cada item da publicação e conferido antes de hospedar (src/publicacao.ts).
    if (sha256(JSON.stringify(pedido.corpo)) !== pedido.hash) {
      pedido.estado = "cancelado";
      await this.#registrar(pedido, "recusado", caminho, { motivo: "o corpo mudou depois da prévia" });
      return { ok: false, motivo: `O conteúdo do pedido ${pedido.id} mudou depois da prévia: cancelado. Nada foi enviado.` };
    }
    // Marca como usado ANTES de enviar: um segundo clique ou chamada em paralelo nunca envia duas vezes,
    // e uma falha no meio do caminho não deixa o código valer para uma segunda tentativa às cegas.
    pedido.estado = "usado";
    const inicio = this.#agora();
    try {
      const resultado = await (pedido.enviar as Enviar<unknown>)(pedido.corpo, { pedido: pedido.id });
      pedido.resultadoDoEnvio = resultado;
      // duracao_ms: do início do envio confirmado até aqui (em publicação em segundo plano, até a devolução do "processando").
      // 0.6.0: `so_para_o_claude` vai ao Claude e nunca ao registro (a autorização leva aí o texto das instruções do dono).
      const { so_para_o_claude: _soParaOClaude, ...resultadoNoRegistro } = resultado;
      await this.#registrar(pedido, "enviado", caminho, { resultado: resultadoNoRegistro, duracao_ms: this.#agora() - inicio, ...(codigo4 ? { codigo4 } : {}) });
      return { ok: true, id: pedido.id, resultado, resumo: `${pedido.previa.titulo} → ${destinatario(pedido.previa)}` };
    } catch (erro) {
      pedido.envioFalhou = true;
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      await this.#registrar(pedido, "erro", caminho, { resultado: { erro: mensagem }, duracao_ms: this.#agora() - inicio, ...(codigo4 ? { codigo4 } : {}) });
      throw erro;
    }
  }

  async #registrar(pedido: Pedido, evento: string, caminho: CaminhoDeConfirmacao | null, extra: Record<string, unknown>): Promise<void> {
    await this.#registro.gravar({
      evento,
      pedido: pedido.id,
      ferramenta: pedido.ferramenta,
      alvo: pedido.previa.alvo,
      // Pedido de formulário: nunca o texto, só o tamanho (e a marca de editado).
      // (O lote não tem texto de pedido: o que vale é o de cada item, que ele mesmo registra, só com o tamanho.)
      ...(pedido.previa.texto !== undefined && !pedido.previa.lote ? (pedido.formulario ? { caracteres: [...pedido.previa.texto].length } : { texto: pedido.previa.texto }) : {}),
      ...(pedido.previa.registro !== undefined ? { descricao: pedido.previa.registro } : {}),
      ...(pedido.editado ? { editado: true } : {}),
      ...(caminho ? { confirmacao: caminho } : {}),
      ...extra,
    });
  }
}
