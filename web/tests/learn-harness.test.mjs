import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatAnswerFollowupMessage,
  formatConceptStudyPrompt,
  formatPlanNodeFocusMessage,
  formatPracticeSubmitMessage,
  formatRetestPrompt,
  getConfidenceColor,
  gradeLearnQuestion,
  layoutLearnPlanDag,
  nearestConfidenceStop,
  parseLearnConclude,
  parseLearnPlan,
  parseLearnProblem,
  parseLearnQuestion,
  parseProbeSummary,
  questionNeedsReveal,
  shuffleOptionsDeterministic,
} from '../src/utils/learnHarness.ts';

test('confidence stops snap accurately and map to color ramp', () => {
  assert.equal(nearestConfidenceStop(0), 0);
  assert.equal(nearestConfidenceStop(22), 30);
  assert.equal(nearestConfidenceStop(50), 50);
  assert.equal(nearestConfidenceStop(83), 90);
  assert.equal(nearestConfidenceStop(98), 100);
  assert.equal(getConfidenceColor(0), '#ef4444');
  assert.equal(getConfidenceColor(100), '#10b981');
});

test('parseLearnQuestion supports YAML/JSON, all 5 kinds, stringified options, and anti-leak rules', () => {
  // Graded check in YAML with accidental "我不确定" + option description
  const checkRes = parseLearnQuestion(`
kind: check
nodeId: n2
question: "B+ 树的非叶子节点是否存储完整数据记录？"
options:
  - value: a
    label: "仅存储索引键与子节点指针"
    description: "这是正确答案，因为叶子才存数据"
  - value: b
    label: "存储完整数据行"
  - value: c
    label: "我不确定"
explanation: "B+ 树将记录集中在叶子层以提升扇出。"
correctAnswer: a
`);
  assert.equal(checkRes.ok, true);
  if (!checkRes.ok) return;
  assert.equal(checkRes.data.kind, 'check');
  assert.equal(checkRes.data.nodeId, 'n2');
  assert.equal(checkRes.data.options.length, 2);
  // Descriptions must be stripped from graded quizzes
  assert.equal(checkRes.data.options[0].description, undefined);
  assert.deepEqual(checkRes.data.correctAnswers, ['a']);
  assert.equal(questionNeedsReveal(checkRes.data), true);

  // Predict in JSON with stringified options
  const predictRes = parseLearnQuestion(JSON.stringify({
    kind: 'predict',
    question: '预测：范式拆分后连接次数？',
    options: JSON.stringify([
      { value: 'up', label: '增加' },
      { value: 'down', label: '减少' },
    ]),
    correctAnswer: 'up',
  }));
  assert.equal(predictRes.ok, true);
  if (!predictRes.ok) return;
  assert.equal(predictRes.data.kind, 'predict');
  assert.equal(questionNeedsReveal(predictRes.data), false);

  // Probe, recall, ask all arrive open
  for (const kind of ['probe', 'recall', 'ask']) {
    const r = parseLearnQuestion(
      kind === 'recall'
        ? `kind: recall\nquestion: "复述 ACID 四个性质"\ncommitted: "原子性、一致性、隔离性、持久性"`
        : kind === 'ask'
        ? `kind: ask\nquestion: "想先从哪一章开始？"\noptions:\n  - { value: ch1, label: "绪论", description: "快速热身" }`
        : `kind: probe\nquestion: "是否了解主键？"\noptions:\n  - { value: y, label: "了解" }\n  - { value: n, label: "不了解" }\ncorrectAnswer: y`
    );
    assert.equal(r.ok, true, `kind=${kind} should parse`);
    if (!r.ok) continue;
    assert.equal(questionNeedsReveal(r.data), false);
    if (kind === 'ask') {
      assert.equal(r.data.options[0].description, '快速热身');
    }
  }

  // Error cases
  assert.equal(parseLearnQuestion('').ok, false);
  assert.equal(parseLearnQuestion('kind: check\noptions: [a, b]').ok, false);
  assert.equal(
    parseLearnQuestion('kind: check\nquestion: "Q"\noptions: [{value: a, label: A}]\ncorrectAnswer: z').ok,
    false
  );
});

test('shuffleOptionsDeterministic is stable and preserves all elements', () => {
  const opts = ['a', 'b', 'c', 'd', 'e'].map((v) => ({ value: v, label: v.toUpperCase() }));
  const first = shuffleOptionsDeterministic(opts, 'seed-42');
  const second = shuffleOptionsDeterministic(opts, 'seed-42');
  assert.deepEqual(first, second);
  assert.deepEqual(first.map((x) => x.value).sort(), ['a', 'b', 'c', 'd', 'e']);
});

test('gradeLearnQuestion and formatAnswerFollowupMessage cover single, multi, dontKnow, and recall', () => {
  const single = parseLearnQuestion(`
kind: check
nodeId: n1
question: "主键能否为 NULL？"
options:
  - { value: no, label: "不能" }
  - { value: yes, label: "可以" }
correctAnswer: no
`);
  assert.equal(single.ok, true);
  if (!single.ok) return;

  const right = gradeLearnQuestion(single.data, {
    selectedValues: ['no'],
    confidence: 88,
    thinking: '实体完整性要求主键非空',
  });
  assert.equal(right.correct, true);
  assert.equal(right.confidence, 90);
  const msg = formatAnswerFollowupMessage(single.data, right);
  assert.match(msg, /判定结果：正确/);
  assert.match(msg, /自评信心度：90%/);
  assert.match(msg, /实体完整性/);

  const dk = gradeLearnQuestion(single.data, {
    selectedValues: ['yes'],
    dontKnow: true,
    confidence: 90,
  });
  assert.equal(dk.dont_know, true);
  assert.equal(dk.correct, null);
  assert.equal(dk.confidence, null);
  assert.deepEqual(dk.selected_values, []);
  assert.match(formatAnswerFollowupMessage(single.data, dk), /我不确定/);

  // Multi-select exact match
  const multi = parseLearnQuestion(`
kind: check
question: "选出所有候选码"
options:
  - { value: a, label: "学号" }
  - { value: b, label: "身份证号" }
  - { value: c, label: "姓名" }
multiSelect: true
correctAnswer: [a, b]
`);
  assert.equal(multi.ok, true);
  if (!multi.ok) return;
  assert.equal(gradeLearnQuestion(multi.data, { selectedValues: ['b', 'a'] }).correct, true);
  assert.equal(gradeLearnQuestion(multi.data, { selectedValues: ['a'] }).correct, false);

  // Recall free text
  const recall = parseLearnQuestion(`
kind: recall
question: "用一句话解释范式分解"
committed: "拆分关系消除冗余"
`);
  assert.equal(recall.ok, true);
  if (!recall.ok) return;
  const rAns = gradeLearnQuestion(recall.data, { selectedValues: [], freeText: '拆表降冗余' });
  assert.equal(rAns.correct, null);
  assert.match(formatAnswerFollowupMessage(recall.data, rAns), /拆表降冗余/);
});

test('parseLearnPlan and layoutLearnPlanDag compute valid topological layers', () => {
  const planRes = parseLearnPlan(`
goal: "掌握事务隔离级别"
nodes:
  - { id: n1, title: "并发异常", status: done }
  - { id: n2, title: "锁协议", status: current }
  - { id: n3, title: "MVCC", status: pending }
  - { id: n4, title: "隔离级别对比", status: pending }
edges:
  - [n1, n2]
  - [n1, n3]
  - [n2, n4]
  - [n3, n4]
`);
  assert.equal(planRes.ok, true);
  if (!planRes.ok) return;
  const layout = layoutLearnPlanDag(planRes.data);
  assert.equal(layout.boxes.length, 4);
  assert.equal(layout.edges.length, 4);
  const layerById = Object.fromEntries(layout.boxes.map((b) => [b.node.id, b.layer]));
  assert.equal(layerById.n1, 0);
  assert.equal(layerById.n2, 1);
  assert.equal(layerById.n3, 1);
  assert.equal(layerById.n4, 2);
  for (const box of layout.boxes) {
    assert.ok(Number.isFinite(box.x) && Number.isFinite(box.y));
  }
});

test('parseLearnProblem and formatPracticeSubmitMessage format R0-R5 ladder actions', () => {
  const probRes = parseLearnProblem(`
mode: discrimination
target: "2NF 与 3NF 判定"
difficulty: 3
statement: "给定 R(A,B,C) 和 F={A→B, B→C}，判断最高范式。"
hints:
  - "R0：先求候选码"
  - "R1：检查非主属性间是否存在传递依赖"
keyMoves:
  - "求出候选码 A"
solution: "最高满足 2NF，不满足 3NF。"
`);
  assert.equal(probRes.ok, true);
  if (!probRes.ok) return;
  assert.equal(probRes.data.mode, 'discrimination');
  assert.equal(probRes.data.difficulty, 3);
  assert.equal(probRes.data.hints.length, 2);

  assert.match(
    formatPracticeSubmitMessage(probRes.data, '候选码是 A', 'attempt'),
    /候选码是 A/
  );
  assert.match(
    formatPracticeSubmitMessage(probRes.data, '', 'hint', 1),
    /R1 模式重述/
  );
  assert.match(
    formatPracticeSubmitMessage(probRes.data, '', 'next'),
    /下一道强化题/
  );
});

test('formatPlanNodeFocusMessage matches canonical roadmap prompt text', () => {
  assert.equal(
    formatPlanNodeFocusMessage({ id: 'n2', title: '并查集与动态连通性' }),
    '请把学习重心切到路线图节点「并查集与动态连通性」（id: n2），继续用互动卡片带我学这个节点。'
  );
});

test('parseProbeSummary, parseLearnConclude, and targeted memory prompts', () => {
  const probeRes = parseProbeSummary(`
goal: 掌握红黑树左旋与变色
solid_ground:
  - 二叉查找树插入
gaps:
  - 2-3 树到左倾红黑树映射
starting_point: 先用 3 节点插入对照 2-3 树分裂
`);
  assert.equal(probeRes.ok, true);
  if (!probeRes.ok) return;
  assert.equal(probeRes.data.goal, '掌握红黑树左旋与变色');
  assert.deepEqual(probeRes.data.solidGround, ['二叉查找树插入']);
  assert.deepEqual(probeRes.data.gaps, ['2-3 树到左倾红黑树映射']);

  const concludeRes = parseLearnConclude(`
target: 最小生成树 Prim 算法
verdict: partial
errorType: 辨析混淆
hintsUsed: 2
takeaway: 区分 Prim 维护点集割边与 Dijkstra 维护源点距离
needsRetest: true
`);
  assert.equal(concludeRes.ok, true);
  if (!concludeRes.ok) return;
  assert.equal(concludeRes.data.verdict, 'partial');
  assert.equal(concludeRes.data.errorType, '辨析混淆');
  assert.equal(concludeRes.data.hintsUsed, 2);
  assert.equal(concludeRes.data.needsRetest, true);

  assert.match(formatRetestPrompt('Dijkstra 负权边', '高信心误解'), /Dijkstra 负权边/);
  assert.match(formatConceptStudyPrompt('BCNF 拆表'), /BCNF 拆表/);
});
