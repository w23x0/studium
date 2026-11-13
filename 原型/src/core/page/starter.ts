// 标准学习环境的起始工程（W23，`docs/设计/会话/学习对话.md` §11.2；W25 起入口里一个 <studium-flow> 画页面上的表，试验中）：
// 新开学习时程序写进第一条 page_change，之后学习对话和改自己写的文件一样能改。这里改了只影响以后新开的学习（旧的按正本里的指纹重放）；提示词 prompts/loop-env.md 照这份写。
// 底座（/page-lib/runtime.js）不在这里：它由核心送 index.html 时插在最前面，学习对话改不了。

const INDEX = `<!doctype html>
<html lang="zh">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <!--
    学习者眼前只有这一页，从上往下读。
    · <studium-flow> 里画页面上的表：他的话（L行号）、直接写给他的话（对话/行号.md）、放进表的内容文件，不用在这里逐个写。
    · 要一直看着的东西，直接写在这里、放在表外面（上方，或改成并排的一栏）。
    · 分段：再写一个 <studium-flow from="某一项的名字">，从那一项起画到下一段的起点；要收起的那段包进 details。
  -->
  <main class="page">
    <studium-flow></studium-flow>
  </main>
</body>
</html>
`;

const STYLE = `/* 阅读样式。颜色用底座给的变量，跟着学习者的浅色 / 深色：
   --studium-bg 底色 · --studium-fg 文字 · --studium-muted 次要文字 · --studium-border 线 · --studium-accent 强调 */
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--studium-bg);
  color: var(--studium-fg);
  font: 16px/1.75 system-ui, -apple-system, 'PingFang SC', 'Noto Sans CJK SC', 'Microsoft YaHei', sans-serif;
}
.page {
  max-width: 46rem;
  margin: 0 auto;
  padding: 1.25rem 1rem 2rem;
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}
/* 表里一项接一项的间距 */
studium-flow { gap: 1.25rem; }
details > summary { cursor: pointer; color: var(--studium-muted); }
h1, h2, h3 { line-height: 1.35; margin: 1.2em 0 0.5em; }
h1 { font-size: 1.5rem; }
h2 { font-size: 1.25rem; }
h3 { font-size: 1.08rem; }
p { margin: 0.6em 0; }
a { color: var(--studium-accent); }
ul, ol { padding-inline-start: 1.4em; }
blockquote {
  margin: 0.8em 0;
  padding: 0.2em 1em;
  border-inline-start: 3px solid var(--studium-border);
  color: var(--studium-muted);
}
code { font-family: ui-monospace, 'Maple Mono', Menlo, monospace; font-size: 0.92em; }
pre {
  overflow-x: auto;
  padding: 0.8em 1em;
  border: 1px solid var(--studium-border);
  border-radius: 8px;
}
table { border-collapse: collapse; margin: 0.8em 0; display: block; overflow-x: auto; }
th, td { border: 1px solid var(--studium-border); padding: 0.35em 0.7em; }
img, svg, video, canvas { max-width: 100%; height: auto; }
.katex-display { overflow-x: auto; overflow-y: hidden; padding: 0.2em 0; }
hr { border: 0; border-top: 1px solid var(--studium-border); margin: 1.5em 0; }
`;

/** 起始工程的文件（路径 → 内容）。 */
export const STARTER_FILES: { path: string; text: string }[] = [
  { path: 'index.html', text: INDEX },
  { path: 'style.css', text: STYLE },
];
