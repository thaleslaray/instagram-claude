// 0.10.2: ig_previa. O conector NUNCA abre o navegador do sistema; a página de prévia (a que desenha como chega no Instagram) é aberta pelo
// próprio Claude, no navegador interno do app. Como o formulário bloqueia a chamada (o Claude não consegue abrir nada enquanto ele está
// aberto), a prévia vem ANTES, por esta ferramenta de leitura: recebe os mesmos dados da escrita, roda a mesma validação (o mesmo
// manipulador da escrita, inclusive subir a imagem local e conferir que ela abre), sobe a página e devolve o endereço e o `previa_id`.
// Depois o Claude chama a escrita com os mesmos dados e o `previa_id`: a imagem já hospedada e conferida não sobe de novo, e a página
// fecha quando o formulário volta.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Contexto } from "../contexto.ts";
import { daChamada, novaColeta, registrarPrevia } from "../previa-da-chamada.ts";
import { subirPrevia } from "../previa-visual.ts";
import { escritaRegistrada, registrarLeitura, respostaJson } from "../respostas.ts";
import type { Escrever } from "../escrita.ts";

/** Que escrita cada `tipo` prevê. */
export const ESCRITA_DO_TIPO = {
  dm: "ig_responder_dm",
  privado: "ig_responder_no_privado",
  lote: "ig_responder_lote",
  post: "ig_publicar_post",
  carrossel: "ig_publicar_carrossel",
  reels: "ig_publicar_reels",
  story: "ig_publicar_story",
  agendamento: "ig_agendar",
} as const;

type TipoDePrevia = keyof typeof ESCRITA_DO_TIPO;

const TIPOS = Object.keys(ESCRITA_DO_TIPO) as [TipoDePrevia, ...TipoDePrevia[]];

/** DM e privado só têm prévia visual com cartão (sem ele, `ig_responder_dm` poderia até enviar direto, com autorização ativa). */
function semCartao(tipo: TipoDePrevia, dados: Record<string, unknown>): boolean {
  if (tipo === "dm" || tipo === "privado") return dados.cartao === undefined;
  if (tipo === "lote") {
    const itens = Array.isArray(dados.itens) ? (dados.itens as Array<Record<string, unknown>>) : [];
    return dados.cartao === undefined && !itens.some((i) => i && typeof i === "object" && i.cartao !== undefined);
  }
  return false;
}

const FRASE_SEM_VISUAL = "Estes dados não têm imagem nem cartão: não há o que mostrar numa prévia. Chame a escrita direto, sem ig_previa.";

export function registrarIgPrevia(server: McpServer, _base: Contexto, registradas: ReadonlySet<string>): void {
  registrarLeitura(
    server,
    "ig_previa",
    {
      title: "Prévia visual de uma escrita com imagem",
      description:
        "Antes de uma escrita com imagem ou cartão (DM ou resposta no privado com `cartao`, lote com cartão, post, carrossel, Reels, story ou agendamento), mostra como vai chegar no Instagram. " +
        "Passe o `tipo` (dm, privado, lote, post, carrossel, reels, story ou agendamento), a `conta` e, em `dados`, os MESMOS argumentos da escrita (o `cartao`, a mídia, a legenda e o `quando`, se for o caso): ig_responder_dm, ig_responder_no_privado, ig_responder_lote, ig_publicar_post, ig_publicar_carrossel, ig_publicar_reels, ig_publicar_story ou ig_agendar. " +
        "Faz a mesma validação da escrita (inclusive subir a imagem do computador e conferir que ela abre), sobe uma página local só de leitura e devolve o endereço e o `previa_id`. O conector nunca abre o navegador: ABRA o endereço no navegador do Claude, ao lado (as ferramentas do navegador interno do app); onde não houver navegador do Claude, mostre o endereço como link. " +
        "Depois chame a escrita com os mesmos dados e o `previa_id`: a imagem já hospedada e conferida não sobe de novo, e a página fecha quando o formulário voltar. A página dura 10 minutos. Não envia, não publica e não agenda nada; o formulário da escrita continua sendo o sim do dono. " +
        'Exemplo: "manda esse cartão para a Ana" (ig_previa com tipo dm e, em dados, o usuario_id e o cartao; depois ig_responder_dm com os mesmos dados e o previa_id).',
      inputSchema: z.strictObject({
        tipo: z.enum(TIPOS).describe("Qual escrita vai ser feita: dm, privado, lote, post, carrossel, reels, story ou agendamento"),
        dados: z.record(z.string(), z.unknown()).describe("Os MESMOS argumentos da escrita (ig_responder_dm, ig_responder_no_privado, ig_responder_lote, ig_publicar_*, ig_agendar), sem `conta` (que vai fora, ao lado de `tipo`) e sem `previa_id`"),
      }),
      outputSchema: z.object({
        url: z.string().describe("O endereço da prévia (só neste computador)"),
        previa_id: z.string().describe("Passe na escrita, junto dos mesmos dados"),
        frase: z.string().describe("A frase para passar ao dono"),
        abrir_no_navegador_do_claude: z.literal(true).describe("Sempre verdadeiro: o endereço é para o Claude abrir no navegador dele, ao lado"),
      }),
    },
    async (args, mcp, ctx) => {
      const { tipo, dados: dadosBrutos } = args as { tipo: TipoDePrevia; dados: Record<string, unknown> };
      const { conta: _conta, previa_id: _previaId, ...dados } = dadosBrutos;
      const nome = ESCRITA_DO_TIPO[tipo];
      const escrita = escritaRegistrada(server, nome);
      if (!escrita || !registradas.has(nome)) throw new Error(`A escrita ${nome} não está disponível aqui (o perfil do servidor a tirou), então não há prévia dela.`);
      if (semCartao(tipo, dados)) throw new Error(FRASE_SEM_VISUAL);

      // Os mesmos dados, a mesma validação: o esquema da escrita confere o que veio.
      const conferido = await escrita.inputSchema["~standard"].validate(dados);
      if (conferido.issues) {
        throw new Error(`Os dados não valem para ${nome}: ${conferido.issues.map((i) => `${(i.path ?? []).map((p) => String(typeof p === "object" ? p.key : p)).join(".") || "dados"}: ${i.message}`).join("; ")}. Nada foi feito.`);
      }

      const coleta = novaColeta();
      let resposta: CallToolResult | undefined;
      // No lugar do formulário, sobe a página. Nada é criado, enviado nem pedido ao dono.
      const escrever: Escrever = Object.assign(
        async (_ferramenta: string, corpo: unknown, montarPrevia: (c: never) => unknown): Promise<CallToolResult> => {
          const { visual } = (await (montarPrevia as (c: unknown) => unknown)(corpo)) as { visual?: Parameters<typeof subirPrevia>[1] };
          if (!visual) throw new Error(FRASE_SEM_VISUAL);
          const pagina = await subirPrevia(ctx, visual);
          const entrada = registrarPrevia(ctx.pedidos, nome, pagina, coleta);
          resposta = respostaJson({
            url: pagina.url,
            previa_id: entrada.id,
            frase: `Prévia pronta: ${pagina.url}. Abra no navegador do Claude, ao lado, e depois chame a escrita com os mesmos dados.`,
            abrir_no_navegador_do_claude: true,
          });
          return resposta;
        },
        { comContexto: () => escrever },
      ) as unknown as Escrever;

      const r = await daChamada.run({ modo: "previa", coleta }, () => escrita.manipulador(conferido.value as never, mcp, escrever, ctx));
      return resposta ?? r;
    },
  );
}
