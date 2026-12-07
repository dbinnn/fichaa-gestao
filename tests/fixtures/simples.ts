export const simples = "simples_nacional";
export const identity =
  "CNPJ: 11222333000181\nPeríodo: 01/09/2026 a 30/09/2026\nEmissão: 20/10/2026 11:41:13\n";
export function receita(
  code: string,
  description: string,
  gross: string,
  returns: string,
  net: string,
) {
  return `Receita: ${code} - ${description}\nAnexo 1   Alíquota nominal do enquadramento 7,30%   Dedução do enquadramento 5.940,00\nRec Bruta Mês   Saldo Credor   Devoluções   Receita Líq Mês   Vl. isento de ICMS/ISS   Vl.monofásico PIS/COFINS\n${gross}       0,00        ${returns}        ${net}        0,00         14.422,00\nApuração dos valores abaixo do limite federal ou sublimite estadual\nBase abaixo do limite federal: ${net}\nIRPJ CSLL COFINS PIS INSS/CPP IPI ICMS ISS\nValor 47,54 30,26 18,81 4,07 358,73 0,00 0,00 0,00\nValor do Imposto: 459,41\n`;
}
export const mercadoria = receita(
  "001",
  "Revenda de mercadoria sem ST/tributação monofásica",
  "11.723,96",
  "71,70",
  "11.652,26",
);
export const mercadoriaSt = receita(
  "002",
  "Revenda de mercadoria com ST do ICMS exceto receitas de exportação",
  "17.392,00",
  "0,00",
  "17.392,00",
);
export const servico = receita(
  "061",
  "Prestação de serviço sujeitos ao Anexo III sem retenção/substituição tributária de ISS",
  "8.475,00",
  "0,00",
  "8.475,00",
);
export const fechamento =
  "Valores no mercado interno por Empresa\nReceita Bruta Total no Mês: 25.867,00\nTotal do Imposto 1.097,47\nValores no mercado externo por Empresa\nReceita Bruta Total no Mês: 0,00\nTotal do Imposto 0,00\nPIS/COFINS monofásico\nTotal: 0,00\nValor da apuração centralizada\nVl Imposto s/ resíduo: 1.097,47\nResíduo Anterior: 0,00\nTotal do Imposto: 1.097,47*\n";
export const das = (body = mercadoriaSt + servico, total = fechamento) =>
  identity + "CONFERÊNCIAS DAS\n" + body + total;
export const icms =
  identity +
  `REGISTRO DE APURAÇÃO DO ICMS
ENTRADAS
Codificação         Valores            ICMS - Valores Fiscais
Contábil Fiscal     Contábeis    Base de Cálculo     Imposto     Isentas ou não Tributadas     Outras
1101 353,25 0,00 0,00 0,00 353,25
1403 20.354,17 0,00 0,00 0,00 20.354,17
1653 739,17 0,00 0,00 0,00 739,17
21.446,59 0,00 0,00 0,00 21.446,59
T O T A I S 21.446,59 0,00 0,00 0,00 21.446,59
`;
