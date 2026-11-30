export const demo = {
  schema_version: "1",
  workspace_ref: "demo",
  input_revision: "synthetic-resume-v1",
  resume:
    "统计学硕士。用 Python、SQL 与 Tableau 分析销售和金融数据。寻找新加坡 Data Analyst 实习。",
  role: "Data Analyst",
  cards: [
    ["sg-01", "Data Analyst Intern", "Meridian Metrics", "SQL dashboards and data cleaning"],
    ["sg-02", "Business Intelligence Intern", "Northbank Labs", "Tableau dashboards"],
    ["sg-03", "Senior Data Analyst", "Delta Analytics", "Lead the analytics team"],
    [
      "sg-04",
      "Product Manager Intern",
      "Stonebridge Apps",
      "Coordinate launches and interview users",
    ],
    ["sg-05", "Data Analyst Intern", "Meridian Metrics", "Duplicate results page entry"],
    ["sg-06", "Risk Analytics Intern", "Caldera Finance", "Python for portfolio risk"],
    ["sg-07", "Data Analyst Intern", "Oceanframe", ""],
    ["sg-08", "Talent Acquisition Intern", "Fernbridge", "Coordinate recruiting events"],
    ["sg-09", "Quantitative Data Intern", "Signal Orchard", "Analyse datasets using Python"],
    ["sg-10", "Head of Analytics", "Baypoint", "Build and manage the analytics department"],
  ].map(([id, title, company, description]) => ({
    id,
    title,
    company,
    description,
    url: `https://careers.example.test/sg/${id === "sg-05" ? "sg-01" : id}`,
    source: "固定样例",
  })),
};
