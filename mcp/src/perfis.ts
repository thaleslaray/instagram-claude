// Perfis de ferramentas (spec 3.12, ideia do IvanBBaev/instagram-mcp: "Package profiles").
// O perfil é lido na partida (IG_PERFIL) e decide QUAIS ferramentas existem. Funciona de forma genérica:
// o filtro olha o grupo da ferramenta (tabela abaixo) e a anotação `readOnlyHint` dela, então uma
// ferramenta de escrita que entrar depois já nasce obedecendo ao perfil.

import type { McpServer, RegisteredTool, ToolAnnotations } from "@modelcontextprotocol/server";
import { ErroConfig, lerCampo } from "./config.ts";

export const GRUPOS = ["conta", "midias", "dms", "comentarios", "publicacao", "insights", "descoberta", "confirmacao", "sistema"] as const;
export type Grupo = (typeof GRUPOS)[number];

export const PERFIS = ["completo", "leitura", "publicar", "atendimento"] as const;
export type Perfil = (typeof PERFIS)[number];

/**
 * Grupo de cada ferramenta. Toda ferramenta do servidor está aqui, e toda entrada daqui existe no servidor
 * (os dois lados são conferidos em test/perfis.test.ts).
 * Ferramenta fora desta tabela só existe no perfil `completo` (ou no `leitura`, se for de leitura).
 * `ig_estado_do_token` está no grupo `sistema`, que nenhum perfil remove.
 */
export const GRUPO_DA_FERRAMENTA: Readonly<Record<string, Grupo>> = {
  ig_estado_do_token: "sistema",
  ig_conta: "conta",
  // 0.10.0: a lista das contas conectadas (leitura).
  ig_contas: "conta",
  // 0.10.0: o painel dos clientes (leitura) e a ficha de cada cliente (nota local).
  ig_painel: "conta",
  ig_ficha: "conta",
  // 0.10.0: abre a página local de contas (guarda token no cofre: some no perfil `leitura`).
  ig_gerenciar_contas: "sistema",
  ig_listar_midias: "midias",
  ig_ver_midia: "midias",
  ig_listar_stories: "midias",
  ig_listar_marcacoes: "midias",
  ig_perfil_publico: "descoberta",
  ig_insights_conta: "insights",
  ig_insights_midia: "insights",
  ig_listar_conversas: "dms",
  ig_ler_conversa: "dms",
  ig_ver_mensagem: "dms",
  ig_perfil_contato: "dms",
  ig_confirmar: "confirmacao",
  ig_confirmar_tela: "confirmacao",
  ig_cancelar_pedido: "confirmacao",
  ig_estado_pedido_tela: "confirmacao",
  ig_cancelar: "confirmacao",
  // 0.10.2: a prévia visual de uma escrita com imagem (leitura: sobe a página local e devolve o endereço; só existe junto das escritas).
  ig_previa: "confirmacao",
  ig_responder_dm: "dms",
  ig_enviar_midia_dm: "dms",
  ig_reagir_dm: "dms",
  ig_autorizar_respostas: "dms",
  ig_responder_dms_autorizado: "dms",
  ig_responder_comentarios_autorizado: "comentarios",
  ig_responder_privado_autorizado: "comentarios",
  ig_parar_autorizacao: "dms",
  ig_estado_da_autorizacao: "dms",
  // 0.11.0: os eventos que só chegam por webhook (webhook com fila).
  ig_eventos_recebidos: "dms",
  // 0.10.0: a configuração da conversa (Messaging API).
  ig_ler_ice_breakers: "dms",
  ig_definir_ice_breakers: "dms",
  ig_apagar_ice_breakers: "dms",
  ig_ler_menu: "dms",
  ig_definir_menu: "dms",
  ig_apagar_menu: "dms",
  ig_listar_boas_vindas: "dms",
  ig_criar_boas_vindas: "dms",
  ig_editar_boas_vindas: "dms",
  ig_apagar_boas_vindas: "dms",
  // 0.12.0: as regras de resposta automática do webhook e o token do Instagram no Worker.
  ig_listar_regras: "dms",
  ig_criar_regra: "dms",
  ig_editar_regra: "dms",
  ig_apagar_regra: "dms",
  ig_pausar_regras: "dms",
  ig_disparos_das_regras: "dms",
  ig_enviar_token_ao_webhook: "dms",
  ig_listar_comentarios: "comentarios",
  ig_ver_comentario: "comentarios",
  ig_listar_respostas: "comentarios",
  ig_responder_comentario: "comentarios",
  ig_responder_no_privado: "comentarios",
  ig_responder_lote: "comentarios",
  ig_comentar_midia: "comentarios",
  ig_esconder_comentario: "comentarios",
  ig_apagar_comentario: "comentarios",
  ig_ligar_comentarios: "comentarios",
  ig_publicar_post: "publicacao",
  ig_publicar_carrossel: "publicacao",
  ig_publicar_reels: "publicacao",
  ig_publicar_story: "publicacao",
  // 0.10.0: agendar (o Worker publica depois), ver a lista, mudar e cancelar.
  ig_agendar: "publicacao",
  ig_listar_agendados: "publicacao",
  ig_reagendar: "publicacao",
  ig_cancelar_agendado: "publicacao",
  ig_status_publicacao: "publicacao",
  ig_limite_publicacao: "publicacao",
};

/**
 * Grupos a mais de uma ferramenta, além do principal da tabela acima. `ig_responder_no_privado` é um comentário
 * que manda DM: `IG_GRUPOS_SO_LEITURA=dms` também a tira. (Quem está no perfil só precisa do grupo principal.)
 */
const GRUPOS_EXTRAS: Readonly<Record<string, readonly Grupo[]>> = {
  ig_responder_no_privado: ["dms"],
  ig_responder_lote: ["dms"],
  // 0.7.0: a autorização também libera respostas públicas a comentários: com `comentarios` só leitura, ela some (e a de DM junto).
  ig_autorizar_respostas: ["comentarios"],
  ig_parar_autorizacao: ["comentarios"],
  // ...e a de comentário só existe junto de ig_autorizar_respostas (que some com `dms` só leitura).
  ig_responder_comentarios_autorizado: ["dms"],
  // 0.9.0: o privado é um comentário que manda DM: `dms` só leitura também a tira (e ela só existe junto de ig_autorizar_respostas).
  ig_responder_privado_autorizado: ["dms"],
};

/**
 * Grupos que o PERFIL também precisa ter para a ferramenta existir. `ig_responder_lote` responde a comentários e a DMs:
 * num perfil sem `dms` (publicar), ela some, em vez de deixar mandar DM por um caminho que o perfil tirou.
 */
const GRUPOS_EXIGIDOS_NO_PERFIL: Readonly<Record<string, readonly Grupo[]>> = {
  ig_responder_lote: ["comentarios", "dms"],
  // 0.7.0: a autorização de comentário se dá por ig_autorizar_respostas (grupo dms): sem ele, esta não teria como ser usada.
  ig_responder_comentarios_autorizado: ["dms"],
  ig_responder_privado_autorizado: ["dms"],
};

const GRUPOS_DO_PERFIL: Record<Perfil, readonly Grupo[]> = {
  completo: GRUPOS,
  leitura: GRUPOS,
  publicar: ["conta", "midias", "publicacao", "comentarios", "confirmacao", "sistema"],
  atendimento: ["conta", "dms", "comentarios", "confirmacao", "sistema"],
};

export interface Politica {
  perfil: Perfil;
  grupos: ReadonlySet<Grupo>;
  /** Grupos em que só as ferramentas de leitura valem (IG_GRUPOS_SO_LEITURA). No perfil `leitura`, são todos. */
  soLeitura: ReadonlySet<Grupo>;
}

const ALIAS_DE_GRUPO: Record<string, Grupo> = { conversas: "dms", dm: "dms", comentario: "comentarios", midia: "midias" };

export function criarPolitica(perfil: Perfil = "completo", soLeitura: readonly Grupo[] = []): Politica {
  return {
    perfil,
    grupos: new Set(GRUPOS_DO_PERFIL[perfil]),
    soLeitura: new Set(perfil === "leitura" ? GRUPOS : soLeitura),
  };
}

type Ambiente = Record<string, string | undefined>;

export function lerPolitica(env: Ambiente = process.env): Politica {
  const bruto = lerCampo(env, "IG_PERFIL").toLowerCase() || "completo";
  if (!(PERFIS as readonly string[]).includes(bruto)) {
    throw new ErroConfig(`IG_PERFIL inválido (${bruto}): use ${PERFIS.join(", ")}.`);
  }
  const soLeitura: Grupo[] = [];
  for (const parte of (env.IG_GRUPOS_SO_LEITURA ?? "").split(",")) {
    const nome = parte.trim().toLowerCase();
    if (nome === "") continue;
    const grupo = ALIAS_DE_GRUPO[nome] ?? (GRUPOS as readonly string[]).find((g) => g === nome);
    if (!grupo) throw new ErroConfig(`IG_GRUPOS_SO_LEITURA inválido (${nome}): use ${GRUPOS.join(", ")}.`);
    soLeitura.push(grupo as Grupo);
  }
  return criarPolitica(bruto as Perfil, soLeitura);
}

/** Decide se a ferramenta existe no perfil. Lê o grupo da tabela e a anotação `readOnlyHint`. */
export function permite(politica: Politica, nome: string, anotacoes: ToolAnnotations | undefined): boolean {
  const leitura = anotacoes?.readOnlyHint === true;
  const grupo = GRUPO_DA_FERRAMENTA[nome];
  if (grupo === undefined) return politica.perfil === "completo" || (politica.perfil === "leitura" && leitura);
  if (!politica.grupos.has(grupo)) return false;
  if ((GRUPOS_EXIGIDOS_NO_PERFIL[nome] ?? []).some((g) => !politica.grupos.has(g))) return false;
  // Sem escrita não há cartão: ig_estado_pedido_tela (leitura, mas só da tela) não faz sentido no perfil `leitura`.
  if (grupo === "confirmacao" && politica.perfil === "leitura") return false;
  return leitura || ![grupo, ...(GRUPOS_EXTRAS[nome] ?? [])].some((g) => politica.soLeitura.has(g));
}

export interface FerramentasRegistradas {
  /** Nomes que passaram pelo filtro e foram registradas. */
  readonly registradas: ReadonlySet<string>;
  /** Nomes que o perfil barrou. */
  readonly barradas: ReadonlySet<string>;
}

/**
 * Faz `server.registerTool` respeitar a política: quem não passa nem chega a ser registrado.
 * Troca o método NA instância (o servidor continua o mesmo objeto, o que o resto do código espera).
 */
export function aplicarPolitica(server: McpServer, politica: Politica): FerramentasRegistradas {
  const registradas = new Set<string>();
  const barradas = new Set<string>();
  const original = server.registerTool.bind(server) as (nome: string, config: { annotations?: ToolAnnotations }, cb: unknown) => RegisteredTool;
  const barrada = { enable() {}, disable() {}, remove() {}, update() {} } as unknown as RegisteredTool;
  (server as unknown as { registerTool: typeof original }).registerTool = (nome, config, cb) => {
    if (!permite(politica, nome, config.annotations)) {
      barradas.add(nome);
      return barrada;
    }
    registradas.add(nome);
    return original(nome, config, cb);
  };
  return { registradas, barradas };
}
