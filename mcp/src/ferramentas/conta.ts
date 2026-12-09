// ig_conta: dados da própria conta profissional (spec 4.1).

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Contexto } from "../contexto.ts";
import { mensagemSemToken } from "../cofre.ts";
import { LISTA_LONGA_DE_CONTAS, listaDeContas, normalizar } from "../contas.ts";
import { temFicha } from "../ficha.ts";
import { abrirPaginaDeContas } from "../pagina-de-contas.ts";
import { registrarApoioDeConfirmacao, registrarLeitura, respostaErro, respostaJson } from "../respostas.ts";
import { limpar } from "../segredos.ts";

export const CAMPOS_CONTA = [
  "id",
  "username",
  "name",
  "biography",
  "followers_count",
  "follows_count",
  "media_count",
  "profile_picture_url",
  "website",
] as const;

// A Meta omite campo vazio (ex.: biography sem texto): por isso quase tudo é opcional.
export const ContaSchema = z.object({
  id: z.string().describe("IG ID da conta"),
  username: z.string().describe("@ da conta, sem a arroba"),
  name: z.string().optional().describe("Nome exibido no perfil"),
  biography: z.string().optional().describe("Bio do perfil (some quando está vazia)"),
  followers_count: z.number().int().optional().describe("Seguidores"),
  follows_count: z.number().int().optional().describe("Contas que ela segue"),
  media_count: z.number().int().optional().describe("Publicações"),
  profile_picture_url: z.string().optional().describe("URL da foto de perfil (temporária, da CDN da Meta)"),
  website: z.string().optional().describe("Site do perfil (some quando está vazio)"),
  aviso: z.string().optional().describe("Presente quando algum campo ficou de fora"),
});

export type Conta = z.infer<typeof ContaSchema>;

export function registrarConta(server: McpServer, base: Contexto): void {
  registrarLeitura(
    server,
    "ig_conta",
    {
      title: "Conta do Instagram",
      description:
        "Mostra os dados da conta profissional do Instagram configurada: @, nome, bio, site, foto e os números de seguidores, seguindo e publicações. " +
        "Use para saber qual conta está conectada ou para números gerais do perfil. Campos vazios na Meta (bio, site) simplesmente não aparecem. " +
        'Exemplos: "quantos seguidores eu tenho?", "qual conta está conectada?".',
      inputSchema: z.strictObject({}),
      outputSchema: ContaSchema,
    },
    async (_args, mcp, ctx) => {
      const { dados, aviso } = await ctx.graph.getComReserva<Record<string, unknown>>(ctx.config.contaId, CAMPOS_CONTA, {}, { signal: mcp.mcpReq.signal });
      const conta = ContaSchema.parse({ ...dados, ...(aviso ? { aviso } : {}) });
      ctx.conta.arroba = conta.username;
      return respostaJson(conta);
    },
  );

  // ---- ig_gerenciar_contas (0.10.0) ----
  // Sem formulário: abrir a página não muda nada sozinho. O token entra pela página, nunca pelo chat.
  registrarApoioDeConfirmacao(
    server,
    "ig_gerenciar_contas",
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    undefined,
    {
      title: "Adicionar ou remover contas do Instagram",
      description:
        "Sobe uma página local para o dono adicionar ou remover contas do Instagram (colar o token de outro portfólio, ver as contas conectadas, remover) e devolve só o endereço: o conector nunca abre o navegador. " +
        "Use quando o dono pedir para adicionar, trocar ou remover uma conta. Subir a página não muda nada sozinho. Abra o endereço no navegador do Claude, ao lado (as ferramentas do navegador interno do app), e passe ao dono a frase que esta ferramenta devolve; onde não houver navegador do Claude, mostre o endereço como link. " +
        "NUNCA peça o token no chat: ele é colado só na página. NUNCA leia a página de contas (ela tem o campo do token). Se já houver uma página aberta, devolve o mesmo endereço. A página fecha sozinha em 10 minutos. " +
        'Exemplos: "quero adicionar uma conta do Instagram", "tira a conta @fulano daqui".',
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        url: z.string().describe("O endereço da página (só neste computador)"),
        frase: z.string().describe("A frase para passar ao dono"),
        abrir_no_navegador_do_claude: z.literal(true).describe("Sempre verdadeiro: o endereço é para o Claude abrir no navegador dele, ao lado"),
      }),
    },
    async () => {
      const aberta = await abrirPaginaDeContas(base);
      return respostaJson({ url: aberta.url, frase: aberta.frase, abrir_no_navegador_do_claude: true });
    },
  );

  // ---- ig_contas (0.10.0) ----
  registrarLeitura(
    server,
    "ig_contas",
    {
      title: "Contas do Instagram conectadas",
      description:
        "Lista as contas profissionais do Instagram que este conector alcança, agrupadas por cliente (um cliente = um token/portfólio), com @, ID, seguidores, número de publicações e de qual token cada uma vem (\"token 1\", \"token 2\"), e embaixo os tokens que falharam (vencido, revogado). Conta que aparece em dois tokens usa o primeiro; isso só vem nos dados (`repetidas`), sem aviso. " +
        "Quando há mais de uma conta, TODA outra ferramenta pede o parâmetro `conta` (o @, com ou sem \"@\", ou o ID): use esta para saber quais existem. Esta é a única que não pede `conta`. O parâmetro `conta` também aceita o nome do cliente. `busca` filtra por parte do @ ou do nome do cliente. " +
        'Exemplos: "quais contas eu tenho conectadas?", "qual o ID da conta @fulano?".',
      inputSchema: z.strictObject({ busca: z.string().max(100).optional().describe("Parte do @ ou do nome do cliente, para ver só essas contas (útil com muitas contas)") }),
      outputSchema: z.object({
        contas: z.array(
          z.object({
            arroba: z.string().nullable().describe("@ da conta, sem a arroba"),
            id: z.string(),
            seguidores: z.number().int().optional(),
            midias: z.number().int().optional(),
            cliente: z.string().describe('O cliente: o nome dado na página de contas, senão o usuário do sistema da Meta, senão "token N"'),
            tem_ficha: z.boolean().describe("A conta tem ficha do cliente (leia com ig_ficha antes de escrever por ela)"),
            token: z.string().describe('De qual token vem: "token 1", "token 2"... (a posição na lista de tokens: primeiro os do campo da extensão, depois os da página de contas)'),
            erro: z.string().optional().describe("Só quando a leitura desta conta falhou"),
          }),
        ),
        tokens_fora: z.array(z.object({ token: z.string(), usuario: z.string().nullable(), motivo: z.string() })),
        repetidas: z.array(z.object({ conta: z.string(), valeu: z.string(), ignorado: z.string() })),
        tokens_sem_conta: z.array(z.object({ token: z.string(), cliente: z.string() })).optional().describe("Tokens que funcionam mas não alcançam mais nenhuma conta: algo mudou do lado da Meta"),
        contas_que_sairam: z
          .array(z.object({ conta: z.string(), id: z.string(), token: z.string(), do_campo_da_extensao: z.boolean() }))
          .optional()
          .describe("Contas que já estiveram conectadas e o token delas não devolve mais: o dono precisa conferir no Gerenciador de Negócios da Meta"),
        aviso: z.string().optional(),
        frase: z.string(),
      }),
    },
    async (args, mcp) => {
      const registro = base.contas;
      await registro.atualizar();
      if (registro.contas.length === 0 && registro.tokens.length === 0) return respostaErro(mensagemSemToken());
      const busca = normalizar(args.busca ?? "");
      const nomeDe = (c: (typeof registro.contas)[number]) => {
        const t = registro.tokens[c.indiceDoToken];
        return t ? registro.nomeDoCliente(t) : `token ${c.indiceDoToken + 1}`;
      };
      const escolhidas = registro.contas.filter((c) => busca === "" || normalizar(`@${c.conta.arroba ?? ""} ${c.id} ${nomeDe(c)}`).includes(busca));
      const lidas = [] as Array<{ arroba: string | null; id: string; seguidores?: number; midias?: number; cliente: string; token: string; tem_ficha: boolean; erro?: string }>;
      for (const c of escolhidas) {
        const token = `token ${c.indiceDoToken + 1}`;
        const cliente = nomeDe(c);
        try {
          await base.espacador.esperar(mcp.mcpReq.signal);
          const d = await c.graph.get<{ username?: unknown; followers_count?: unknown; media_count?: unknown }>(c.id, { fields: "id,username,followers_count,media_count" }, { signal: mcp.mcpReq.signal });
          if (typeof d.username === "string" && d.username !== "") c.conta.arroba = d.username;
          lidas.push({
            arroba: c.conta.arroba,
            id: c.id,
            ...(typeof d.followers_count === "number" ? { seguidores: d.followers_count } : {}),
            ...(typeof d.media_count === "number" ? { midias: d.media_count } : {}),
            cliente,
            token,
            tem_ficha: temFicha(base, c.id),
          });
        } catch (erro) {
          lidas.push({ arroba: c.conta.arroba, id: c.id, cliente, token, tem_ficha: temFicha(base, c.id), erro: limpar(erro instanceof Error ? erro.message : String(erro)) });
        }
      }
      const tokensFora = registro.tokens.filter((t) => !t.ok).map((t) => ({ token: `token ${t.posicao}`, usuario: t.usuario, motivo: t.motivo ?? "falhou" }));
      const repetidas = registro.repetidas.map((r) => ({ conta: r.arroba ? `@${r.arroba}` : r.id, valeu: `token ${r.token_mantido}`, ignorado: `token ${r.token_ignorado}` }));
      // 0.10.1: o que mudou do lado da Meta nunca passa em silêncio: token sem conta e conta que saiu.
      const semConta = registro.tokensSemConta().map((t) => ({ token: `token ${t.posicao}`, cliente: registro.nomeDoCliente(t) }));
      const queSairam = registro.contasQueSairam().map((c) => ({ conta: c.arroba ? `@${c.arroba}` : c.id, id: c.id, token: `token ${c.token}`, do_campo_da_extensao: c.do_campo }));
      const aviso = busca === "" && lidas.length > LISTA_LONGA_DE_CONTAS ? `A lista está longa (${lidas.length} contas). Para achar uma, use \`busca\` (parte do @ ou do nome do cliente).` : undefined;
      const linhaDe = (c: (typeof lidas)[number]) => `- ${c.arroba ? `@${c.arroba}` : c.id} (${c.id}${c.seguidores !== undefined ? `, ${c.seguidores.toLocaleString("pt-BR")} ${c.seguidores === 1 ? "seguidor" : "seguidores"}` : ""}${c.midias !== undefined ? `, ${c.midias.toLocaleString("pt-BR")} ${c.midias === 1 ? "publicação" : "publicações"}` : ""})${c.erro ? ` não li: ${c.erro}` : ""}`;
      const blocos: string[] = [];
      for (const t of registro.tokens) {
        const dele = lidas.filter((c) => c.token === `token ${t.posicao}`);
        if (dele.length > 0) blocos.push([`${registro.nomeDoCliente(t)} (token ${t.posicao}):`, ...dele.map(linhaDe)].join("\n"));
      }
      const total = registro.contas.length;
      const cabecalho =
        busca !== "" ? `${lidas.length} de ${total} ${total === 1 ? "conta" : "contas"} ${lidas.length === 1 ? "combina" : "combinam"} com "${args.busca}"${lidas.length > 0 ? `: ${listaDeContas(escolhidas)}` : ""}.` : lidas.length === 0 ? "Nenhuma conta disponível." : `${lidas.length === 1 ? "1 conta conectada" : `${lidas.length} contas conectadas`}: ${listaDeContas(registro.contas)}.`;
      const frase = [cabecalho, ...blocos, ...tokensFora.map((t) => `${t.token}${t.usuario ? ` (${t.usuario})` : ""} ficou fora: ${t.motivo}`), ...registro.problemasDeConta(), ...(aviso ? [aviso] : [])].join("\n");
      return respostaJson({
        contas: lidas,
        tokens_fora: tokensFora,
        repetidas,
        ...(semConta.length > 0 ? { tokens_sem_conta: semConta } : {}),
        ...(queSairam.length > 0 ? { contas_que_sairam: queSairam } : {}),
        ...(aviso ? { aviso } : {}),
        frase,
      });
    },
  );
}
