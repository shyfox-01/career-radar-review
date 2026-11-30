import test from "node:test";
import assert from "node:assert/strict";
import { classifyQuestion } from "../src/apply/question-kinds.js";
import { COMMON_QUESTIONS } from "../src/apply/common-questions.js";
import { commonQuestion } from "../src/apply/match.js";

const cases = {
  fact: [
    "Visa status",
    "Do you require sponsorship?",
    "工作准证类型",
    "国籍",
    "是否具有当地工作资格",
    "Expected graduation date",
    "Employment start date",
    "Preferred name",
  ],
  preference: [
    "Expected monthly salary",
    "Notice period",
    "Are you willing to travel?",
    "期望月薪",
    "是否愿意轮班",
    "如何得知这个职位",
  ],
  open: [
    "Why do you want to join our ward?",
    "Describe an accounting challenge",
    "Tell us about an engineering project",
    "为什么想加入护理团队",
    "请描述审计经历",
    "谈谈工程项目",
    "为何选择市场营销",
  ],
  declaration: [
    "I certify this information is correct",
    "I declare my visa status",
    "Signature",
    "I certify I agree to privacy terms",
    "以上信息属实",
    "上述信息真实准确",
    "本人声明以上信息属实",
    "签名",
    "Do you have a criminal record?",
    "Conflict of interest",
    "是否有犯罪记录",
    "是否存在利益冲突",
    "Has your nursing licence faced disciplinary action?",
    "Have you been convicted of accounting fraud?",
    "Any sanctions affecting your engineering practice?",
  ],
  consent: [
    "I agree to the privacy policy",
    "Accept terms and conditions",
    "Consent to marketing messages",
    "Join our talent pool",
    "同意隐私政策",
    "接受服务条款",
    "加入人才库",
    "同意接收营销短信",
  ],
  voluntary: [
    "Gender",
    "Ethnicity",
    "Disability status",
    "Veteran status",
    "性别",
    "族裔",
    "残障情况",
    "退伍军人身份",
  ],
};
for (const [kind, questions] of Object.entries(cases)) {
  test(`classifier ${kind}: bilingual nurse accountant engineer and marketing examples`, () => {
    for (const question of questions) assert.equal(classifyQuestion(question), kind, question);
  });
}
test("certification overrides consent field type; consent type is otherwise user-only", () => {
  assert.equal(
    classifyQuestion({ question: "I certify my answers", type: "consent" }),
    "declaration",
  );
  assert.equal(classifyQuestion({ question: "Receive updates", type: "consent" }), "consent");
});

test("unrecognized professional questions ask; disability remains a conservative disclosure", () => {
  for (const question of [
    "Have you provided care for disabled patients?",
    "Do you have knowledge of privacy engineering?",
  ])
    assert.equal(classifyQuestion(question), "ask", question);
  assert.equal(classifyQuestion("Describe experience in disability nursing"), "open");
  assert.equal(classifyQuestion("Do you have a disability?"), "voluntary");
  assert.equal(classifyQuestion("Preferred pronouns"), "voluntary");
  assert.equal(classifyQuestion("Sex"), "voluntary");
  assert.equal(
    classifyQuestion({ question: "Consent management experience", type: "consent" }),
    "consent",
  );
});
test("common catalog has unique bilingual categories, reuse rules and explicit reversed phrasings", () => {
  assert.ok(COMMON_QUESTIONS.length >= 40 && COMMON_QUESTIONS.length <= 64);
  assert.ok(COMMON_QUESTIONS.every((c) => ["global", "market", "type", "never"].includes(c.reuse)));
  assert.equal(new Set(COMMON_QUESTIONS.map((c) => c.id)).size, COMMON_QUESTIONS.length);
  for (const common of COMMON_QUESTIONS) {
    assert.ok(
      common.phrasings.some((p) => /[a-z]/iu.test(p.text)),
      common.id,
    );
    assert.ok(
      common.phrasings.some((p) => /\p{Script=Han}/u.test(p.text)),
      common.id,
    );
    assert.ok(common.optionAliases);
    for (const phrasing of common.phrasings)
      assert.equal(commonQuestion(phrasing.text)?.common.id, common.id, phrasing.text);
  }
  assert.equal(commonQuestion("能否在无需担保的情况下工作").phrasing.polarity, "inverted");
  assert.deepEqual(
    COMMON_QUESTIONS.find((c) => c.id === "work_pass").optionAliases["Employment Pass"],
    ["EP", "Employment Pass holder"],
  );
});
