// Short made-up resumes from many fields, with the roles a person reading them would search
// for first. The role list is checked against them: a field's own role must be among the first
// suggestions, and a resume outside software and data must not be offered those jobs.
export const ROLE_RESUMES = Object.freeze([
  {
    field: "nursing",
    avoid: /sales|engineer|marketing/iu,
    text: "Registered nurse with two years in a medical ward at a public hospital. Patient care, medication administration, wound dressing and vital signs monitoring. BCLS certified.",
    expect: /nurse/iu,
  },
  {
    field: "accounting",
    avoid: /sales|engineer|nurse/iu,
    text: "Accounts assistant at a trading company: full set of accounts, accounts payable and receivable, bank reconciliation, GST filing and month-end closing in Xero.",
    expect: /account|bookkeep/iu,
  },
  {
    field: "mechanical engineering",
    avoid: /architectural|sales|marketing/iu,
    text: "Mechanical engineering graduate. Designed brackets in SolidWorks and AutoCAD, ran stress analysis, final-year project on HVAC efficiency, internship at a precision engineering plant.",
    expect: /mechanical|design engineer|hvac/iu,
    technical: true,
  },
  {
    field: "human resources",
    avoid: /engineer|laboratory|sales/iu,
    text: "HR assistant handling recruitment: screened resumes, scheduled interviews, onboarded new hires, kept HRIS records and prepared payroll inputs.",
    expect: /\bhr\b|human resource|recruit|talent/iu,
  },
  {
    field: "kitchen",
    avoid: /engineer|laboratory|sales/iu,
    text: "Line cook at a hotel restaurant: food preparation, kitchen hygiene and HACCP, mise en place for the menu, receiving and rotating kitchen stock.",
    expect: /cook|chef|kitchen/iu,
  },
  {
    field: "teaching",
    avoid: /engineer|sales|maintenance/iu,
    text: "Primary school relief teacher: lesson planning, classroom management, marking and parent communication; tutoring secondary mathematics in the evenings.",
    expect: /teacher|tutor|educator/iu,
  },
  {
    field: "logistics",
    avoid: /nurse|teacher|marketing/iu,
    text: "Logistics coordinator: booked shipments, prepared freight forwarding documents and customs declarations, tracked warehouse inventory and scheduled deliveries.",
    expect: /logistic|shipping|freight|warehouse/iu,
  },
  {
    field: "software",
    avoid: /sales|nurse|maintenance/iu,
    text: "Built React and Node.js web applications with REST APIs and PostgreSQL; Git, code review and unit testing in an agile team.",
    expect: /software|developer|frontend|backend|full stack/iu,
    technical: true,
  },
  {
    field: "data",
    avoid: /sales|marketing|account executive/iu,
    text: "Data analyst intern: SQL queries, Python data cleaning, Tableau dashboards and Excel reports on sales performance.",
    expect: /data/iu,
    technical: true,
  },
  {
    field: "retail",
    avoid: /engineer|laboratory|research/iu,
    text: "Retail sales associate at a fashion store: met monthly sales targets, served customers, handled the POS, visual merchandising and stock replenishment.",
    expect: /retail|sales|store/iu,
  },
  {
    field: "law",
    avoid: /sales|engineer|laboratory/iu,
    text: "Paralegal at a law firm: drafted contracts, legal research, prepared case files and court filings, supported conveyancing matters.",
    expect: /legal|paralegal|conveyancing/iu,
  },
  {
    field: "graphic design",
    avoid: /digital marketing|sales|engineer/iu,
    text: "Graphic designer: Adobe Photoshop, Illustrator and InDesign; social media visuals, brand guidelines and print collaterals for retail clients.",
    expect: /design/iu,
  },
  {
    field: "administration",
    avoid: /engineer|laboratory|research/iu,
    text: "Administrative assistant: answered calls, scheduled meetings, data entry and filing, prepared invoices and ordered office supplies.",
    expect: /admin|office|receptionist|clerk/iu,
  },
  {
    field: "customer service",
    avoid: /sales|engineer|research/iu,
    text: "Customer service officer at a call centre: handled inbound calls, resolved complaints, updated the CRM and met service level targets.",
    expect: /customer service|call cent|contact cent|customer support/iu,
  },
  {
    field: "marketing",
    avoid: /engineer|laboratory|maintenance/iu,
    text: "Marketing intern at a consumer brand. Ran the brand's Instagram and TikTok accounts and grew followers by 40%. Planned the content strategy, wrote copywriting for campaigns and edited short videos.",
    expect: /marketing|social media|content/iu,
  },
  {
    field: "quantity surveying",
    avoid: /sales|nurse|laboratory/iu,
    text: "Quantity surveying graduate: cost estimation, bills of quantities, tender documents, site measurement and progress claims for building projects.",
    expect: /quantity surveyor|cost/iu,
  },
  {
    field: "laboratory",
    avoid: /maintenance|sales|architectural/iu,
    text: "Laboratory technician: PCR, cell culture, sample preparation, laboratory safety and accurate data recording in a biomedical research lab.",
    expect: /lab|research|scientist|technician/iu,
  },
  {
    field: "security",
    avoid: /sales|laboratory|marketing/iu,
    text: "Security officer: patrolling, access control, CCTV monitoring and incident reports at a commercial building.",
    expect: /security/iu,
  },
]);

// Titles of software and data jobs, which a resume from another field must not be offered.
export const TECH_TITLE =
  /software|developer|data scientist|data engineer|machine learning|\bai\b|backend|frontend|full stack|devops|cloud/iu;
