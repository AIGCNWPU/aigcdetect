function fragmentView(item) {
  return {
    fragmentId: item.fragmentId,
    ...(item.chapterId ? { chapterId: item.chapterId, chapter: item.chapter } : {}),
    start: item.start,
    end: item.end,
    text: item.text,
    score: item.score,
    label: item.label,
    labelZh: item.labelZh,
    sentenceIndexes: item.sentenceIndexes,
    paragraphStart: item.paragraphStart,
    paragraphEnd: item.paragraphEnd,
    characterCount: item.characterCount,
    modelVersion: item.modelVersion,
    modelVersions: item.modelVersions,
    thresholds: item.thresholds,
  };
}

function compactAi(aiRisk, { detail = 'compact' } = {}) {
  if (!aiRisk) return undefined;
  const findings = Array.isArray(aiRisk.findings) ? aiRisk.findings : [];
  const view = {
    status: aiRisk.status,
    summary: aiRisk.summary,
    documentScore: aiRisk.documentScore,
    distribution: aiRisk.distribution,
    unscoredCount: findings.filter(item => item.status !== 'success').length,
    fragments: (aiRisk.fragments || []).filter(item => item.label === 'ai' || item.label === 'suspected-ai').map(fragmentView),
  };
  if (detail === 'full') { view.findings = findings; view.paragraphScores = aiRisk.paragraphScores || []; }
  if (Array.isArray(aiRisk.chapterResults)) {
    view.chapters = aiRisk.chapterResults.map(chapter => ({
      chapterId: chapter.chapterId,
      chapter: chapter.chapter,
      ...compactAi(chapter, { detail }),
    }));
  }
  if (aiRisk.platformPolicies) view.platformPolicies = aiRisk.platformPolicies;
  return view;
}

export function presentAnalysis(result, { detail = 'compact', section } = {}) {
  const data = {
    status: result.status,
    contentHash: result.contentHash,
    coverage: result.coverage,
    incompleteServices: result.incompleteServices || [],
  };
  if (!section || section === 'ai') data.aiRisk = compactAi(result.aiRisk, { detail });
  if (!section || section === 'proofreading') {
    data.proofreading = result.proofreading ? {
      summary: result.proofreading.summary,
      completedStages: result.proofreading.completedStages,
      totalStages: result.proofreading.totalStages,
      stages: (result.proofreading.stages || []).map(stage => ({
        id: stage.id,
        name: stage.name,
        category: stage.category,
        objective: stage.objective,
        checks: stage.checks,
        status: stage.status,
        summary: stage.summary,
        findingCount: stage.findingCount,
        coverage: stage.coverage,
        issues: stage.issues || [],
      })),
      issues: result.proofreading.issues || [],
    } : undefined;
  }
  if (!section || section === 'quality') data.quality = result.quality;
  const summary = [
    data.aiRisk?.summary,
    data.proofreading?.summary,
    data.quality?.summary,
  ].filter(Boolean).join('\n');
  const scoreNote = data.aiRisk ? '得分为未校准的 AI 类得分，不是概率。' : '';
  return { summary: [summary, scoreNote].filter(Boolean).join('\n'), data };
}

export function presentRewrite(result) {
  return {
    summary: `已生成 ${result.proposals?.length || 0} 条改写建议。建议需人工核对，不表示检测分数会下降。`,
    data: {
      status: result.status,
      workTitle: result.workTitle,
      chapters: result.chapters,
      proposals: result.proposals,
    },
  };
}

export function presentImport(result, kind) {
  const title = kind === 'news' ? result.title : `${result.workTitle || '未命名作品'} · ${result.title}`;
  return {
    summary: `已提取「${title}」。提取状态 ${result.extractionStatus}，完整性 ${result.completeness}。${result.notice || ''}`,
    data: result,
  };
}

export function presentStatus(status) {
  const lines = [
    `EGTE ${status.egte.reachable ? '可连接' : '不可连接'}`,
    `文本模型 ${status.model.configured ? (status.model.reachable ? '已配置且可连接' : '已配置但当前不可连接') : '未配置'}`,
    `静态解析 ${status.parser.enabled ? (status.parser.reachable ? '可连接' : '已启用但不可连接') : '未启用'}`,
    `浏览器渲染 ${status.browser.enabled ? (status.browser.reachable ? '可连接' : '已启用但不可连接') : '未启用'}`,
  ];
  return { summary: lines.join('\n'), data: status };
}
