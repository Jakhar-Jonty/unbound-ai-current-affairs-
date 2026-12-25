'use strict';

/**
 * Deterministic offline provider for local development and tests. It builds valid
 * output from the source item so the whole pipeline can run without an API key.
 * Headlines containing "[irrelevant]" are marked not relevant; "[fail]" throws.
 */
/**
 * Translation mode: marks each English string as Hindi ("[हिंदी] …"), keeping the
 * numbers so the checks pass. Article titles containing "[bad-hindi]" drop a number.
 */
function mockTranslate({ article, includeArticle, questions }) {
  const hi = (s) => `[हिंदी] ${s}`;
  const data = {
    ...(includeArticle ? {
      article: {
        title: article.title.includes('[bad-hindi]') ? hi(article.title.replace(/\d/g, '')) : hi(article.title),
        summary: hi(article.summary),
        body: hi(article.body),
        background: article.background ? hi(article.background) : '',
        keyPoints: (article.keyPoints || []).map(hi),
        mainsAngle: { points: (article.mainsAngle?.points || []).map(hi), question: article.mainsAngle?.question ? hi(article.mainsAngle.question) : '' },
        upscRelevance: hi(article.upscRelevance || 'UPSC'),
      },
    } : {}),
    questions: questions.map((q) => ({ id: String(q._id), stem: hi(q.stem), options: q.options.map(hi), explanation: hi(q.explanation) })),
  };
  return { raw: JSON.stringify(data), data, model: 'mock-1' };
}

function createMockProvider() {
  return {
    name: 'mock',
    model: 'mock-1',
    async generateJSON({ context }) {
      if (context?.kind === 'translate') return mockTranslate(context);
      // Briefing script: "[bad-script]" in a title returns a script missing that story.
      if (context?.kind === 'briefing') {
        const hi = context.lang === 'hi';
        const pad = (s) => `${s} ${hi ? 'यह खबर परीक्षा के लिए महत्वपूर्ण है और इसे ध्यान से याद रखें।' : 'This matters for the exam, and here is the fact worth remembering from it.'}`.repeat(2);
        const data = {
          intro: hi ? 'नमस्ते। आज की ब्रीफिंग में आपका स्वागत है। आज की बड़ी खबरें सुनिए।' : 'Hello and welcome to today’s briefing. Here are the big stories you need to know today.',
          segments: context.stories.filter((s) => !s.title.includes('[bad-script]')).map((s) => ({ id: s.id, text: pad(`${s.title}. ${s.summary}`) })),
          outro: hi ? 'आज के तीन तथ्य याद रखें। और आज का क्विज़ ज़रूर हल करें।' : 'Remember three facts from today. And don’t forget to take today’s quiz.',
        };
        return { raw: JSON.stringify(data), data, model: 'mock-1' };
      }
      if (context?.kind === 'importance') {
        const t = context.article?.title || '';
        const importance = t.includes('[low]') ? 2 : t.includes('[mid]') ? 3 : 4;
        const data = { importance, importanceReason: 'Mock rating' };
        return { raw: JSON.stringify(data), data, model: 'mock-1' };
      }
      const item = context?.item || {};
      const title = item.title || 'Untitled';
      if (title.includes('[fail]')) throw new Error('Mock provider failure');
      // "[dup]": the same event as the first already-covered article shown, if any.
      const recent = context?.recent || [];
      if (title.includes('[dup]') && recent.length) {
        const data = { relevant: false, relevanceReason: `Same event as: ${recent[0].title}`, duplicateOf: recent[0].id, importance: 1, importanceReason: '', title: '', summary: '', body: '', keyPoints: [], upscRelevance: '', exams: [], gsPaper: 'PRELIMS', subjects: [], keywords: [], factsToVerify: [], questions: [] };
        return { raw: JSON.stringify(data), data, model: 'mock-1' };
      }
      const data = title.includes('[irrelevant]')
        ? { relevant: false, relevanceReason: 'Not useful for exam preparation', importance: 1, importanceReason: '', title: '', summary: '', body: '', background: '', mainsAngle: { points: [], question: '' }, keyPoints: [], upscRelevance: '', exams: [], gsPaper: 'PRELIMS', subjects: [], keywords: [], factsToVerify: [], questions: [] }
        : {
          relevant: true,
          relevanceReason: 'Policy development relevant to governance',
          duplicateOf: '',
          // Test hooks: "[low]" / "[mid]" / "[top]" in the headline set the rating.
          importance: title.includes('[low]') ? 2 : title.includes('[mid]') ? 3 : title.includes('[top]') ? 5 : 4,
          importanceReason: 'Mock rating',
          title,
          summary: `Summary of: ${title}. ${item.description || ''}`.slice(0, 400),
          body: `What happened in "${title}". ${item.fullText || item.description || ''} This paragraph explains the key provisions and the implications for India.`,
          background: 'Background: the constitutional and legal context a student needs, including the institution involved and earlier decisions on the subject.',
          keyPoints: [`Key point about ${title}`, 'Second key point'],
          mainsAngle: { points: ['Significance for cooperative federalism', 'Challenges in implementation', 'Way forward: clearer rules and monitoring'], question: `Critically examine the significance of "${title}" for governance in India. (15 marks)` },
          upscRelevance: 'Relevant to GS Paper II: government policies and interventions.',
          exams: ['upsc', 'state-psc', 'ssc'],
          gsPaper: 'GS2',
          subjects: ['governance', 'polity'],
          keywords: ['scheme', 'policy'],
          factsToVerify: [`The headline claim: ${title}`],
          questions: [
            {
              stem: `Which of the following best describes the news item "${title}"?`,
              options: ['A governance reform', 'A sports result', 'A film release', 'A weather report'],
              correctIndex: 0,
              explanation: 'The item concerns a governance reform; the other options are unrelated to the news.',
              difficulty: 'easy',
            },
            {
              stem: 'Consider the following statements about the item. Which is correct?',
              options: ['Statement 1 only', 'Statement 2 only', 'Both 1 and 2', 'Neither 1 nor 2'],
              correctIndex: 2,
              explanation: 'Both statements are supported by the explainer, so option C is correct.',
              difficulty: 'medium',
            },
          ],
        };
      return { raw: JSON.stringify(data), data, model: 'mock-1' };
    },
  };
}

module.exports = { createMockProvider };
