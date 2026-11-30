const fixtures = new Map([
  [
    "analyst",
    {
      title: "Data Analyst Intern",
      company: "Meridian Metrics · 模拟公司",
      facts: {
        full_name: "Example Applicant",
        email: "candidate@example.test",
        degree: "Master of Science",
      },
      evidence: [
        ["sql", "I used SQL to analyse weekly sales data in a coursework project."],
        ["dashboards", "I built a Tableau dashboard to present key metrics."],
        ["research", "I compared statistical models for a class project."],
      ],
      body: `<label for="name">Full name</label><input id="name" type="text" required maxlength="60">
      <label for="email">Email address</label><input id="email" type="email" required>
      <label for="project">Describe your experience with SQL and dashboards</label><textarea id="project" required maxlength="400"></textarea>
      <label for="start">Earliest available start date</label><input id="start" type="date" required>
      <fieldset><legend>Do you need sponsorship?</legend>
        <label><input type="radio" name="sponsor" value="yes" required>Yes</label>
        <label><input type="radio" name="sponsor" value="no">No</label></fieldset>
      <label for="cv">Upload résumé</label><input id="cv" type="file" required>
      <label><input id="statement" type="checkbox" required>I certify the information is true</label>
      <label><input id="privacy" type="checkbox" required>I agree to the privacy policy</label>
      <label for="gender">Gender (voluntary)</label><select id="gender"><option value="">Choose</option><option value="decline">Prefer not to say</option><option value="woman">Woman</option></select>`,
    },
  ],
  [
    "research",
    {
      title: "研究助理（实习）",
      company: "远湾研究 · 模拟公司",
      facts: { full_name: "样例申请者" },
      evidence: [
        ["python", "我在课程项目中用 Python 清洗并分析了公开数据。"],
        ["validation", "我用留出的样本检查了模型结果。"],
        ["slides", "我把研究步骤整理成课堂汇报。"],
      ],
      body: `<label>姓名<input name="name" required></label>
      <label for="work">描述你的数据研究经历</label><textarea id="work" required maxlength="300"></textarea>
      <label for="days">每周可工作天数</label><select id="days" required><option value="">请选择</option><option value="3">3 天</option><option value="5">5 天</option></select>
      <label for="pay">期望月薪</label><input id="pay" type="number" min="0" max="100000" required>
      <label><input id="approval" type="checkbox" required>本人确认所填内容真实</label>
      <label><input id="terms" type="checkbox" required>我同意隐私条款</label>
      <label for="extra">其他说明</label><textarea id="extra" maxlength="200"></textarea>`,
    },
  ],
]);

export const fixtureList = [...fixtures].map(([id, { title, company }]) => ({
  id,
  title,
  company,
}));
export const fixtureFor = (id) => fixtures.get(id);

export function fixtureHtml(id) {
  const fixture = fixtureFor(id);
  if (!fixture) throw new Error("模拟表单不存在。");
  return `<!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; base-uri 'none'">
    <title>模拟申请表</title><form data-application-fixture>${fixture.body}
    <button type="submit" disabled>模拟表单结束</button></form>`;
}
