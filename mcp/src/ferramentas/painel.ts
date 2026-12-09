// 0.10.0, para quem cuida de vários clientes: ig_painel (o que pede ação em cada conta, numa chamada só) e ig_ficha (a nota de cada cliente).
// As duas são locais ou só de leitura: nenhuma pede formulário.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Contexto } from "../contexto.ts";
import { gravarFicha, lerFicha, MAXIMO_DA_FICHA } from "../ficha.ts";
import { esquecerPainel, lerPainel } from "../painel.ts";
import { registrarApoioDeConfirmacao, registrarLeitura, respostaJson } from "../respostas.ts";

const ContaDoPainelSchema = z.object({
  arroba: z.string().nullable().describe("@ da conta, sem a arroba"),
  id: z.string(),
  dms_sem_resposta: z.number().int().optional().describe("DMs em que a última mensagem é da pessoa e ainda dá para responder (24 h)"),
  comentarios_sem_resposta: z.number().int().optional().describe("Comentários dos últimos 7 dias, nos 10 posts mais recentes, que a conta ainda não respondeu"),
  dms_parcial: z.boolean().optional().describe("true: o número de DMs é \"pelo menos\" (a leitura parou nas 200 conversas mais recentes)"),
  comentarios_parcial: z.boolean().optional().describe("true: algum post tem mais comentários do que a leitura alcançou"),
  token_caiu: z.boolean().optional(),
  agendados_24h: z.number().int().optional().describe("Posts agendados que saem nas próximas 24 h (só com o Worker que agenda ligado)"),
  agendamentos_que_falharam: z.number().int().optional().describe("Posts agendados que não saíram, dos últimos 7 dias: veja o motivo em ig_listar_agendados"),
  erro: z.string().optional().describe("Só quando nada da conta foi lido: o motivo"),
  avisos: z.array(z.string()).optional().describe("Quando só uma parte falhou: o que ficou sem ler"),
  tem_ficha: z.boolean().describe("A conta tem ficha do cliente (leia com ig_ficha antes de escrever por ela)"),
  em_dia: z.boolean().describe("Nada pede ação nesta conta"),
});

export function registrarPainel(server: McpServer, base: Contexto): void {
  registrarLeitura(
    server,
    "ig_painel",
    {
      title: "Painel dos clientes",
      description:
        "Mostra, numa chamada só, o que pede ação em cada conta conectada, agrupado por cliente: DMs sem resposta, comentários sem resposta dos últimos 7 dias (nos 10 posts mais recentes), posts agendados para as próximas 24 h e agendamentos que falharam (com o Worker ligado), token caído e se a conta tem ficha. " +
        "Devolve também `frase`: uma linha por cliente, só com o que pede ação. O resultado fica guardado por 5 minutos; `atualizar: true` lê tudo de novo. Uma conta que falha vira uma linha com o motivo, sem derrubar o painel. " +
        'Use para "o que tem pra hoje?", "como estão meus clientes?", "quem está pendente?": uma chamada, não conta por conta. Não pede `conta`.',
      inputSchema: z.strictObject({ atualizar: z.boolean().optional().describe("true: ignora o resultado guardado e lê tudo de novo") }),
      outputSchema: z.object({
        gerado_em: z.string().describe("Quando foi lido (ISO UTC)"),
        do_cache: z.boolean().describe("true: é o resultado guardado há menos de 5 minutos"),
        clientes: z.array(
          z.object({
            cliente: z.string().describe('O cliente: o nome dado na página de contas, senão o usuário do sistema da Meta, senão "token N"'),
            token: z.string(),
            token_caiu: z.boolean(),
            motivo: z.string().optional().describe("Só quando o token do cliente falhou"),
            sem_conta: z.boolean().optional().describe("true: o token funciona mas não alcança mais nenhuma conta (algo mudou na Meta): é problema, não está em dia"),
            contas_que_sairam: z.array(z.string()).optional().describe("As contas (@ ou ID) que já estiveram conectadas e este token não devolve mais"),
            contas: z.array(ContaDoPainelSchema),
          }),
        ),
        total: z.object({ contas: z.number().int(), dms: z.number().int(), comentarios: z.number().int(), com_pendencia: z.number().int(), com_problema: z.number().int() }),
        frase: z.string().describe("Uma linha por cliente, só com o que pede ação"),
        aviso_dos_agendados: z.string().optional().describe("Só quando o Worker está ligado e a lista dos agendados não pôde ser lida"),
        aviso_do_worker: z.string().optional().describe("Só quando o Worker está ligado e é de uma versão menor que a do conector (ou de antes de ter número de versão): publique-o de novo"),
      }),
    },
    async (args, mcp, ctx) => {
      const r = await lerPainel(ctx, { ...(args.atualizar !== undefined ? { atualizar: args.atualizar } : {}), signal: mcp.mcpReq.signal });
      return respostaJson(r as unknown as Record<string, unknown>);
    },
  );

  // Sem formulário: a ficha é uma nota local, não muda nada na Meta.
  registrarApoioDeConfirmacao(
    server,
    "ig_ficha",
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    undefined,
    {
      title: "Ficha do cliente",
      description:
        "Lê ou grava a ficha de uma conta: um texto livre com o que vale sempre para aquele cliente (tom de voz, o que não falar, preços, horários). Fica no computador do dono. " +
        `Com \`acao: "ler"\`, devolve o texto (ou diz que não há). Com \`acao: "gravar"\`, o \`texto\` SUBSTITUI a ficha inteira (até ${MAXIMO_DA_FICHA.toLocaleString("pt-BR")} caracteres; para acrescentar, leia antes e grave tudo; texto vazio apaga). ` +
        "ANTES de escrever qualquer coisa por uma conta (responder, publicar, agendar), leia a ficha dela e siga. Se o dono disser algo que vale sempre para aquele cliente, ofereça guardar na ficha: só grave se ele concordar. " +
        'Exemplos: "o que a ficha da Loja da Ana diz?", "guarda na ficha da Mia: não fala preço por DM".',
      inputSchema: z.strictObject({
        acao: z.enum(["ler", "gravar"]).describe("ler ou gravar"),
        texto: z.string().max(20_000).optional().describe(`Só com gravar: o texto novo da ficha, que substitui o de antes (até ${MAXIMO_DA_FICHA.toLocaleString("pt-BR")} caracteres)`),
      }),
      outputSchema: z.object({
        acao: z.enum(["ler", "gravar"]),
        tem_ficha: z.boolean(),
        texto: z.string().optional().describe("Só ao ler: o texto da ficha"),
        caracteres: z.number().int().optional().describe("O tamanho da ficha"),
        frase: z.string(),
      }),
    },
    async (args, _mcp, ctx) => {
      const quem = ctx.conta.arroba ? `@${ctx.conta.arroba}` : ctx.config.contaId;
      if (args.acao === "ler") {
        const texto = lerFicha(ctx, ctx.config.contaId);
        if (texto === null) return respostaJson({ acao: "ler", tem_ficha: false, frase: `${quem} ainda não tem ficha.` });
        return respostaJson({ acao: "ler", tem_ficha: true, texto, caracteres: [...texto].length, frase: `Ficha de ${quem}.` });
      }
      if (args.texto === undefined) throw new Error("Para gravar, mande o `texto` da ficha (ele substitui o de antes; vazio apaga). Nada foi guardado.");
      const caracteres = gravarFicha(ctx, ctx.config.contaId, args.texto);
      esquecerPainel(ctx);
      return respostaJson({
        acao: "gravar",
        tem_ficha: caracteres > 0,
        caracteres,
        frase: caracteres > 0 ? `Ficha de ${quem} guardada (${caracteres.toLocaleString("pt-BR")} caracteres).` : `Ficha de ${quem} apagada.`,
      });
    },
  );
}
