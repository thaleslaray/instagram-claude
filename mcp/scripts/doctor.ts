// `npm run doctor`: confere config, token(s), conta(s), permissões e a chave do Uploadcare, só lendo.

import { escolherCofre } from "../src/cofre.ts";
import { escolherArmazemDeExtras, lerListaDeTokens } from "../src/tokens-extras.ts";
import { lerCampo, lerConfig } from "../src/config.ts";
import { descobrirContas, RegistroDeContas } from "../src/contas.ts";
import { rodarDoctor } from "../src/doctor.ts";
import { ClienteGraph } from "../src/graph.ts";
import { lerPolitica } from "../src/perfis.ts";

try {
  const config = lerConfig();
  const cofre = escolherCofre(config);
  const { tokens, doCampo } = await lerListaDeTokens(cofre, escolherArmazemDeExtras(config));
  const contas = new RegistroDeContas();
  await contas.descobrir(() => descobrirContas({ config, tokens, doCampo, preferida: config.contaId || null }));
  process.exitCode = await rodarDoctor({
    contexto: { config, graph: contas.primeira()?.graph ?? new ClienteGraph({ config, cofre }), cofre, conta: { arroba: null }, contas },
    politica: lerPolitica(),
    uploadcare: lerCampo(process.env, "IG_UPLOADCARE_PUBLIC_KEY") !== "",
  });
} catch (erro) {
  console.log(`FALHA  configuração: ${erro instanceof Error ? erro.message : String(erro)}`);
  process.exitCode = 1;
}
