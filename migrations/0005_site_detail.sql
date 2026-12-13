-- 混元导航 · 站点详情页（/sites/{id}.html）
-- 为 links 增加：封面图 cover、核心亮点 highlights（每行一条）、详情正文 detail（Markdown）

ALTER TABLE links ADD COLUMN cover TEXT NOT NULL DEFAULT '';
ALTER TABLE links ADD COLUMN highlights TEXT NOT NULL DEFAULT '';
ALTER TABLE links ADD COLUMN detail TEXT NOT NULL DEFAULT '';

-- 示例：为精选条目「办公小浣熊」补一份完整详情，可直接在后台编辑或删除
UPDATE links SET
  highlights = '零代码数据分析
可逐页编辑的 AI PPT
一图读懂长文档
桌面智能体执行
技能模版复用',
  detail = '## 这是什么

办公小浣熊是商汤科技推出的 AI 办公智能体，基于自研日日新大模型，定位为「能搞定工作的 AI 助手」。它支持用自然语言处理 Excel、PDF 等 20 余种文件，覆盖数据分析、PPT 生成、任务规划与知识库问答。

## 主要功能

- **数据分析**：上传 Excel / CSV，用自然语言完成清洗、运算与可视化，不用写公式
- **生成 PPT**：输入主题或上传文档，一键生成可逐页编辑的演示文稿
- **任务规划**：把复杂问题自动拆解为可执行步骤，辅助研究与决策
- **一图读懂**：把长文档与数据图表转化为一张信息图
- **知识库问答**：基于上传文档构建私有知识库，自然语言检索答案
- **桌面智能体**：在本地处理文件、操控浏览器、执行定时重复任务

## 适合谁用

- 需要反复做周报、月报的业务与运营同学
- 想把手工 Excel 流程自动化的分析师
- 希望快速产出汇报材料的团队

## 使用建议

> 先上传一份真实文件跑通分析流程，再决定是否把它接进日常工作流。

1. 从「数据分析」或「PPT 生成」切入，这两个场景收益最直接
2. 把重复任务沉淀为技能模版，后续一键复用
3. 涉及敏感数据时，优先使用支持本地处理的桌面端'
WHERE id = 1001;
