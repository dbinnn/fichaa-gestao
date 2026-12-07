import "dotenv/config";
import { productionIssues } from "../server/runtime-config.js";
const issues = productionIssues();
if (issues.length) {
  for (const issue of issues) console.error(issue);
  process.exitCode = 1;
} else
  console.log(
    "Configuração de produção validada. Acesso restrito aos perfis ativos do escritório.",
  );
