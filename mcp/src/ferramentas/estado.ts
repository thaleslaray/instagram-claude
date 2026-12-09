// ig_estado_do_token: sempre registrada, em qualquer perfil (grupo `sistema`).

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Contexto } from "../contexto.ts";
import { verificarEstado } from "../estado.ts";
import type { Politica } from "../perfis.ts";
import { clienteTemFormulario, clienteTemTela, registrarLeitura, respostaJson } from "../respostas.ts";
import { comandoParaLigarNoClaudeCode } from "../escrita.ts";

const EstadoSchema = z.object({
  saudavel: z.boolean(),
  keychain: z.object({ token_cadastrado: z.boolean() }),
  conta: z.union([z.object({ id: z.string(), username: z.string() }), z.object({ erro: z.string() })]).nullable(),
  permissoes: z.union([z.object({ concedidas: z.array(z.string()) }), z.object({ erro: z.string() })]).nullable(),
  tokens: z
    .array(
      z.object({
        token: z.string().describe('"token 1", "token 2": a posição do token na lista (o valor nunca aparece)'),
        usuario: z.string().nullable().describe("O nome do usuário do sistema da Meta (`/me`)"),
        ok: z.boolean(),
        motivo: z.string().optional().describe("Só quando o token falhou (vencido, revogado): por quê. As contas dos outros tokens continuam"),
        contas: z.array(z.object({ id: z.string(), username: z.string().nullable() })).describe("As contas do Instagram que este token alcança"),
        permissoes: z.union([z.object({ concedidas: z.array(z.string()) }), z.object({ erro: z.string() })]).nullable(),
      }),
    )
    .describe("Um bloco por token, sem o valor dele"),
  graph_versao: z.string(),
  perfil: z.string().describe("Perfil de ferramentas ativo (IG_PERFIL)"),
  grupos_so_leitura: z.array(z.string()),
  problemas: z.array(z.string()),
  avisos: z.array(z.string()).describe("Coisas que não são defeito, como a mesma conta em mais de um token; não mudam `saudavel`"),
  worker: z
    .object({ versao: z.string().nullable().describe("A versão do Worker; null nos Workers de antes da 0.11.1, que não informam"), aviso: z.string().optional().describe("Só quando o Worker está atrasado em relação ao conector: publique-o de novo (\"atualizar o Worker\")") })
    .optional()
    .describe("Só quando o webhook com fila está configurado e respondeu"),
  keychain_sincronizado: z.boolean().optional().describe("Só na cópia da extensão: o token do campo está guardado no cofre do computador (Keychain no Mac, arquivo cifrado no Windows), onde a aba Code o procura"),
  aviso_keychain: z.string().optional().describe("Só quando a gravação falhou: a aba Code pode não achar o token"),
  este_app: z
    .object({
      formulario: z.boolean().describe("Este app abre formulário (a aba Code)? Só onde abre, as ações de escrita aparecem e rodam"),
      cartao: z.boolean().describe("Este app declara tela (cartão de prévia, MCP Apps)? Sozinho, não libera as ações de escrita"),
    })
    .describe("O que o app que está conversando com este servidor declarou"),
  para_o_claude: z.string().optional().describe("Só quando o app não abre formulário: onde estão as ações de escrita e o que mostrar ao dono da conta"),
});

/** Para o Claude: neste app a conversa só lê; as ações de escrita estão na cópia `instagram` do Claude Code (aba Code). */
function fraseSemFormulario(): string {
  return (
    "Este app não abre formulário, então publicar, responder (inclusive em lote) e apagar não aparecem aqui: a conversa só lê. " +
    "Essas ações estão na cópia `instagram` do Claude Code, na aba Code, onde o dono da conta confirma num formulário. " +
    "Se essa cópia não existir, mostre a ele este comando para rodar no Terminal, uma vez (o token e o IG ID já são guardados pela extensão quando o Claude Desktop abre, então basta ter colado o token no campo da extensão e reiniciado o Claude Desktop; depois, abrir uma sessão nova na aba Code): " +
    comandoParaLigarNoClaudeCode(process.argv[1])
  );
}

export function registrarEstado(server: McpServer, ctx: Contexto, politica: Politica): void {
  registrarLeitura(
    server,
    "ig_estado_do_token",
    {
      title: "Estado do token e da conta",
      description:
        "Confere se o token está cadastrado no cofre do computador (Keychain no Mac, arquivo cifrado no Windows) e mostra um bloco por token (o nome do usuário do sistema da Meta, as contas do Instagram que ele alcança e as permissões concedidas; o token que falhou diz por quê), a versão da Graph e o perfil de ferramentas ativo. " +
        "Na cópia da extensão traz também `keychain_sincronizado` (o token do campo foi guardado onde a aba Code o procura) e, se falhou, `aviso_keychain`. " +
        "Nunca mostra o token. Use quando uma ferramenta falhar por permissão ou token, ou para saber o que este servidor pode fazer. " +
        "Traz também `este_app` ({formulario, cartao}: o que o app que está conversando declarou) e, num app sem formulário, uma frase dizendo que as ações de escrita estão na cópia `instagram` do Claude Code (aba Code) e o comando para ligá-la. " +
        'Exemplos: "o token está valendo?", "que permissões eu tenho?".',
      inputSchema: z.strictObject({}),
      outputSchema: EstadoSchema,
    },
    async (_args, mcp) => {
      const formulario = clienteTemFormulario(server, mcp);
      const estado = await verificarEstado(ctx, politica, mcp.mcpReq.signal);
      return respostaJson(
        EstadoSchema.parse({
          ...estado,
          este_app: { formulario, cartao: clienteTemTela(server, mcp) },
          ...(formulario ? {} : { para_o_claude: fraseSemFormulario() }),
        }),
      );
    },
  );
}
