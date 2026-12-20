import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAlgoVizBlock, resolveNavStep } from '../src/utils/algoViz/engine.ts';
import { SUPPORTED_PRESETS } from '../src/utils/algoViz/presets.ts';

test('key_indexed_counting reproduces exact PPT example, 4 phases, stability, and hand-calc milestones', () => {
  const res = parseAlgoVizBlock(`
preset: key_indexed_counting
title: "键索引计数：PPT 原例与四阶段手算表"
input: [d, a, c, f, f, b, d, b, f, b, e, a]
alphabet: [a, b, c, d, e, f]
`);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const viz = res.data;

  assert.equal(viz.phases.length, 4);
  assert.deepEqual(
    viz.phases.map((p) => p.label),
    ['统计频率', '计算累计值', '分发到 aux', '拷回 a']
  );
  // 1 initial + 12 freq + 6 cum + 12 dist + 12 copy = 43 frames
  assert.equal(viz.frames.length, 43);
  assert.equal(viz.toggles[0]?.id, 'showSub');
  assert.equal(viz.toggles[0]?.defaultValue, true);

  // Exact 4 milestone snapshots
  assert.deepEqual(viz.milestoneSnapshots.m1.values, [0, 2, 3, 1, 2, 1, 3]);
  assert.deepEqual(viz.milestoneSnapshots.m2.values, [0, 2, 5, 6, 8, 9, 12]);
  assert.deepEqual(viz.milestoneSnapshots.m3.values, [2, 5, 6, 8, 9, 12, 12]);
  assert.deepEqual(viz.milestoneSnapshots.m4.values, [
    'a', 'a', 'b', 'b', 'b', 'c', 'd', 'd', 'e', 'f', 'f', 'f',
  ]);
  // Stability check: original indices for equal keys strictly ascending
  assert.deepEqual(viz.milestoneSnapshots.m4.subs, [
    1, 11, 5, 7, 9, 2, 0, 6, 10, 3, 4, 8,
  ]);

  // Phase granularity stepping jumps cleanly 0 -> 12 -> 18 -> 30 -> 42 and back
  let cur = 0;
  const visitedPhaseStops = [cur];
  for (let i = 0; i < 4; i += 1) {
    cur = resolveNavStep(viz, cur, 'next', 'phase');
    visitedPhaseStops.push(cur);
  }
  assert.deepEqual(visitedPhaseStops, [0, 12, 18, 30, 42]);
  assert.equal(resolveNavStep(viz, 42, 'prev', 'phase'), 30);
  assert.equal(resolveNavStep(viz, 12, 'prev', 'phase'), 0);

  // Step granularity advances by 1
  assert.equal(resolveNavStep(viz, 0, 'next', 'step'), 1);
  assert.equal(resolveNavStep(viz, 5, 'prev', 'step'), 4);
});

test('all 20 built-in presets compile cleanly with synchronized frames and milestones', () => {
  assert.equal(SUPPORTED_PRESETS.length, 20);
  for (const preset of SUPPORTED_PRESETS) {
    const res = parseAlgoVizBlock(`preset: ${preset}`);
    assert.equal(res.ok, true, `preset ${preset} should compile cleanly`);
    if (!res.ok) continue;
    assert.ok(res.data.frames.length >= 2, `preset ${preset} should have >=2 frames`);
    const isVisualLab = [
      'shortest_path_compare',
      'bellman_ford',
      'dag_shortest_path',
      'topological_sort',
      'floyd_warshall',
    ].includes(preset);
    if (!isVisualLab) {
      assert.ok(res.data.phases.length >= 1, `preset ${preset} should define phases`);
      assert.ok(res.data.milestones.length >= 1, `preset ${preset} should produce milestones`);
    } else {
      assert.ok(res.data.frames.length >= 2, `preset ${preset} should define frames`);
    }
  }
});

test('heap_sort produces synchronized array + binary tree and sorts output', () => {
  const res = parseAlgoVizBlock(`
preset: heap_sort
input: [4, 1, 7, 3, 9, 2]
`);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const firstStructures = res.data.frames[0].structures;
  assert.equal(firstStructures[0].kind, 'array');
  assert.equal(firstStructures[1].kind, 'tree');
  assert.deepEqual(res.data.milestoneSnapshots.heap_sorted.values, ['1', '2', '3', '4', '7', '9']);
});

test('dijkstra computes exact shortest paths on default weighted graph', () => {
  const res = parseAlgoVizBlock(`preset: dijkstra`);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const lastMilestone = res.data.milestones[res.data.milestones.length - 1];
  const snap = res.data.milestoneSnapshots[lastMilestone.id];
  // 0->0:0, 0->2->1:3, 0->2:2, 0->2->1->3:8, 0->2->1->3->4:10, 0->2->1->3->4->5:13
  assert.deepEqual(snap.values, [0, 3, 2, 8, 10, 13]);
});

test('custom declarative YAML with matrix + delta ops + auto-clear + milestones works', () => {
  const res = parseAlgoVizBlock(`
title: "0-1 背包 DP 演示"
phases:
  - id: r1
    label: "物品 1"
    codeLang: cpp
    code: |
      dp[i][c] = max(dp[i-1][c], dp[i-1][c-w] + v);
initial:
  title: "初始第 0 行"
  structures:
    - kind: matrix
      id: dp
      label: "dp[i][c]"
      rowHeaders: ["i=0", "i=1"]
      colHeaders: [0, 1, 2]
      rows:
        - [0, 0, 0]
        - [null, null, null]
steps:
  - phase: r1
    title: "填 dp[1][2]"
    caption: "读取 dp[0][0] 与 dp[0][2]，写入 3"
    activeLines: [1]
    vars: { i: 1, c: 2 }
    ops:
      - { op: matrixState, target: dp, cells: [[0, 0], [0, 2]], state: read }
      - { op: matrixSet, target: dp, row: 1, col: 2, value: 3, sub: "↖", state: write }
    milestone:
      id: m1
      label: "物品 1 结束"
      values: [0, 0, 3]
      changedIndices: [2]
  - phase: r1
    title: "固化结果"
    ops:
      - { op: matrixState, target: dp, cells: [[1, 2]], state: done }
`);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const f1 = res.data.frames[1];
  const mat1 = f1.structures[0];
  assert.equal(mat1.kind, 'matrix');
  if (mat1.kind === 'matrix') {
    assert.equal(mat1.rows[0][0].state, 'read');
    assert.equal(mat1.rows[1][2].value, 3);
    assert.equal(mat1.rows[1][2].state, 'write');
  }
  // Step 2 auto-clears transient read/write states while preserving done/empty
  const f2 = res.data.frames[2];
  const mat2 = f2.structures[0];
  if (mat2.kind === 'matrix') {
    assert.equal(mat2.rows[0][0].state, 'default');
    assert.equal(mat2.rows[1][0].state, 'empty');
    assert.equal(mat2.rows[1][2].state, 'done');
  }
  assert.deepEqual(res.data.milestoneSnapshots.m1.values, [0, 0, 3]);
});

test('shortest_path_compare exposes 3 tabs x 2 scenarios and exposes Dijkstra negative-edge failure', () => {
  const res = parseAlgoVizBlock('preset: shortest_path_compare');
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const viz = res.data;
  assert.deepEqual(viz.tabs?.map((t) => t.id), ['dijkstra', 'dag', 'bellman_ford']);
  assert.deepEqual(viz.scenarios?.map((s) => s.id), ['nonneg', 'neg']);
  assert.ok(viz.variants);

  // Under neg (-4): Dijkstra fails with rejected edge & mismatch verdict
  const djNeg = viz.variants['dijkstra::neg'];
  assert.ok(djNeg);
  const djNegLast = djNeg.frames[djNeg.frames.length - 1];
  assert.equal(djNegLast.verdict?.status, 'mismatch');
  assert.match(djNegLast.verdict?.computed || '', /a=2/);
  assert.match(djNegLast.verdict?.expected || '', /a=1/);
  assert.ok(
    djNeg.frames.some(
      (f) => f.comparison?.outcome === 'reject' &&
        f.structures.some((s) => s.kind === 'graph' && s.edges.some((e) => e.state === 'rejected'))
    ),
    'Dijkstra under neg edge must render a rejected edge & comparison'
  );

  // Under neg (-4): DAG & Bellman-Ford match exact ground truth s=0, a=1, b=5, t=3
  const dagNeg = viz.variants['dag::neg'];
  const bfNeg = viz.variants['bellman_ford::neg'];
  // Initial frame MUST hold unrelaxed distances (s=0, others ∞)
  const bfInitGraph = bfNeg.frames[0].structures.find((s) => s.kind === 'graph');
  assert.ok(bfInitGraph && bfInitGraph.kind === 'graph');
  const bfInitVals = Object.fromEntries(bfInitGraph.nodes.map((n) => [n.id, n.value]));
  assert.deepEqual(bfInitVals, { s: '0', a: '∞', b: '∞', t: '∞' });
  assert.equal(dagNeg.frames[dagNeg.frames.length - 1].verdict?.status, 'ok');
  assert.equal(bfNeg.frames[bfNeg.frames.length - 1].verdict?.status, 'ok');
  assert.match(bfNeg.frames[bfNeg.frames.length - 1].verdict?.computed || '', /s=0, a=1, b=5, t=3/);

  // Under nonneg (1): all three succeed with a=2, t=4
  for (const tab of ['dijkstra', 'dag', 'bellman_ford']) {
    const v = viz.variants[`${tab}::nonneg`];
    const last = v.frames[v.frames.length - 1];
    assert.equal(last.verdict?.status, 'ok', `${tab}::nonneg should succeed`);
    assert.match(last.verdict?.computed || '', /s=0, a=2, b=5, t=4/);
  }
});

test('bellman_ford detects negative cycles, topological_sort outputs valid order, floyd_warshall updates matrix', () => {
  const cycRes = parseAlgoVizBlock(`
preset: bellman_ford
nodes: [s, a, b]
edges:
  - [s, a, 1]
  - [a, b, -2]
  - [b, a, -1]
start: s
`);
  assert.equal(cycRes.ok, true);
  if (cycRes.ok) {
    const last = cycRes.data.frames[cycRes.data.frames.length - 1];
    assert.equal(last.verdict?.status, 'cycle');
  }

  const topoRes = parseAlgoVizBlock('preset: topological_sort');
  assert.equal(topoRes.ok, true);
  if (topoRes.ok) {
    const last = topoRes.data.frames[topoRes.data.frames.length - 1];
    const arr = last.structures.find((s) => s.kind === 'array');
    assert.ok(arr && arr.kind === 'array');
    const out = arr.cells.map((c) => c.value);
    assert.equal(out.length, 6);
    assert.ok(out.indexOf('A') < out.indexOf('C'));
    assert.ok(out.indexOf('C') < out.indexOf('E'));
    assert.ok(out.indexOf('E') < out.indexOf('F'));
  }

  const floydRes = parseAlgoVizBlock('preset: floyd_warshall');
  assert.equal(floydRes.ok, true);
  if (floydRes.ok) {
    const last = floydRes.data.frames[floydRes.data.frames.length - 1];
    const mat = last.structures.find((s) => s.kind === 'matrix');
    assert.ok(mat && mat.kind === 'matrix');
    // Shortest path 0->1(3)->2(2)->3(1) = 6 < direct edge 7
    assert.equal(mat.rows[0][3].value, '6');
  }
});

test('malformed YAML and unknown preset return clean error results', () => {
  const badPreset = parseAlgoVizBlock('preset: non_existent_algo');
  assert.equal(badPreset.ok, false);

  const badYaml = parseAlgoVizBlock('title: [unclosed');
  assert.equal(badYaml.ok, false);

  const empty = parseAlgoVizBlock('   ');
  assert.equal(empty.ok, false);
});
