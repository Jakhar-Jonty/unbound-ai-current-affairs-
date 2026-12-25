import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from './auth';
import { getGuestQuiz, isGuestSaved, listGuestSaves, toggleGuestSave } from './guest';
import { cacheArticle, canUseOffline, getCachedArticle, getBookmarksSnapshot, saveBookmarksSnapshot, syncPinned } from './offline';

const isOffline = (err) => err?.status === 0;


const PAGE = 20;

function nextPage(last) {
  return last.page * last.limit < last.total ? last.page + 1 : undefined;
}

export function useArticles({ subject, subjects, exams, q } = {}) {
  const multi = subjects?.length ? [...subjects].sort().join(',') : undefined;
  const examList = exams?.length ? [...exams].sort().join(',') : undefined;
  return useInfiniteQuery({
    queryKey: ['articles', { subject, subjects: multi, exams: examList, q }],
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ page: String(pageParam), limit: String(PAGE) });
      if (subject) params.set('subject', subject);
      else if (multi) params.set('subjects', multi);
      if (examList) params.set('exams', examList);
      if (q) params.set('q', q);
      return api(`/articles?${params}`, { signal });
    },
    initialPageParam: 1,
    getNextPageParam: nextPage,
  });
}

/**
 * Top stories: the most important articles (rated 4–5) from the last 36 hours,
 * most important first. Empty until the server has rated recent articles.
 */
/** "Today in 5 facts": Prelims facts from the day's most important stories. */
export function useTodayFacts({ exams } = {}) {
  const examList = exams?.length ? [...exams].sort().join(',') : undefined;
  return useQuery({
    queryKey: ['facts', { exams: examList }],
    queryFn: ({ signal }) => api(`/facts/today${examList ? `?exams=${examList}` : ''}`, { signal }),
    staleTime: 5 * 60 * 1000,
  });
}

/** The week's most important stories, for the Sunday recap. */
export function useWeekTop({ exams } = {}) {
  const examList = exams?.length ? [...exams].sort().join(',') : undefined;
  return useQuery({
    queryKey: ['articles', 'week', { exams: examList }],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ sort: 'top', since: String(7 * 24), minImportance: '3', limit: '10' });
      if (examList) params.set('exams', examList);
      return api(`/articles?${params}`, { signal }).then((r) => r.items);
    },
    staleTime: 10 * 60 * 1000,
  });
}

export function useTopStories({ exams } = {}) {
  const examList = exams?.length ? [...exams].sort().join(',') : undefined;
  return useQuery({
    queryKey: ['articles', 'top', { exams: examList }],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ sort: 'top', since: '36', minImportance: '4', limit: '4' });
      if (examList) params.set('exams', examList);
      return api(`/articles?${params}`, { signal }).then((r) => r.items);
    },
    staleTime: 5 * 60 * 1000,
  });
}

/** Article detail. Every opened article is kept for offline reading; offline, the saved copy is shown. */
export const useArticle = (id) => useQuery({
  queryKey: ['article', id],
  enabled: !!id,
  queryFn: async ({ signal }) => {
    try {
      const { article } = await api(`/articles/${id}`, { signal });
      if (canUseOffline()) cacheArticle(article);
      return article;
    } catch (err) {
      if (!isOffline(err)) throw err;
      const cached = await getCachedArticle(id);
      if (!cached) throw new Error('You’re offline and this article hasn’t been saved for offline reading.');
      return { ...cached, offline: true };
    }
  },
});
export const useTaxonomy = () => useQuery({ queryKey: ['taxonomy'], queryFn: () => api('/taxonomy'), staleTime: 24 * 3600 * 1000 });
export const useMeta = () => useQuery({ queryKey: ['meta'], queryFn: () => api('/meta'), staleTime: 3600 * 1000, retry: 1 });

export function useTodayQuiz() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['quiz', 'today', user?.id],
    queryFn: ({ signal }) => api('/quizzes/today', { signal }),
    retry: (count, err) => err.status !== 404 && count < 2,
  });
}

export function useQuiz(id) {
  const { user } = useAuth();
  return useQuery({ queryKey: ['quiz', id, user?.id], queryFn: ({ signal }) => api(`/quizzes/${id}`, { signal }), enabled: !!id });
}

export const useQuizzes = () => useInfiniteQuery({
  queryKey: ['quizzes'],
  queryFn: ({ pageParam, signal }) => api(`/quizzes?type=daily&page=${pageParam}&limit=${PAGE}`, { signal }),
  initialPageParam: 1,
  getNextPageParam: nextPage,
});

function useMeQuery(key, path, options = {}) {
  const { user } = useAuth();
  return useQuery({ queryKey: ['me', user?.id, ...key], queryFn: ({ signal }) => api(path, { signal }), enabled: !!user?.id, ...options });
}

export const useAttempt = (id) => useMeQuery(['attempt', id], `/attempts/${id}`, { enabled: !!id });
export const useMyAttempts = () => useMeQuery(['attempts'], '/me/attempts?limit=50');
export const useProgress = () => useMeQuery(['progress'], '/me/progress');
/**
 * Saved items. When online, the list is snapshotted and every saved article is
 * downloaded for offline reading; when offline, the snapshot is shown.
 */
export function useBookmarks() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['me', user?.id, 'bookmarks'],
    enabled: !!user?.id,
    queryFn: async ({ signal }) => {
      try {
        const data = await api('/me/bookmarks?limit=50', { signal });
        await saveBookmarksSnapshot(user.id, data);
        const savedArticleIds = data.items.filter((b) => b.itemType === 'article' && b.item).map((b) => String(b.item.id));
        const missing = canUseOffline() ? await syncPinned(savedArticleIds) : [];
        // Download saved articles in the background (premium).
        Promise.all(missing.map((aid) => api(`/articles/${aid}`).then((r) => cacheArticle(r.article, { pinned: true })).catch(() => {})));
        return data;
      } catch (err) {
        if (!isOffline(err)) throw err;
        const snap = await getBookmarksSnapshot(user.id);
        if (!snap) throw err;
        return { ...snap, offline: true };
      }
    },
  });
}

export const useLeaderboard = () => {
  const { user } = useAuth();
  return useQuery({ queryKey: ['leaderboard', user?.id], queryFn: ({ signal }) => api('/leaderboard/weekly', { signal }), staleTime: 30 * 1000 });
};

export const usePracticeSubjects = () => useQuery({ queryKey: ['practice-subjects'], queryFn: () => api('/practice/subjects'), staleTime: 5 * 60 * 1000 });

export function usePracticeSet(subject) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['me', user?.id, 'practice', subject],
    queryFn: ({ signal }) => api(`/practice/questions?subject=${subject}&count=10`, { signal }),
    enabled: !!subject,
    staleTime: Infinity,
    gcTime: 0,
  });
}

export function useSubmitAttempt(quizId) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body) => api(`/quizzes/${quizId}/attempts`, { method: 'POST', body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['quiz'] });
      qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

/** Bookmark state for one item plus a toggle. */
/**
 * Bookmark state for one item plus a toggle. Signed in: saved on the server.
 * Guest: saved on this device (moved to the account at sign-in). `item` is a
 * snapshot shown in the guest's Saved tab.
 */
export function useBookmarkToggle(itemType, itemId, item) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const guest = !user?.id;
  const statusKey = guest ? ['guest-save', itemType, itemId] : ['me', user?.id, 'bookmark-status', itemType, itemId];
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => (guest
      ? isGuestSaved(itemType, itemId)
      : api(`/me/bookmarks/status?itemType=${itemType}&ids=${itemId}`).then((r) => r.bookmarks[itemId] || null)),
    enabled: !!itemId && !user?.offline,
  });
  const toggle = useMutation({
    mutationFn: async () => {
      if (guest) return toggleGuestSave(itemType, itemId, item);
      if (status.data) {
        await api(`/me/bookmarks/${status.data}`, { method: 'DELETE' });
        return null;
      }
      const r = await api('/me/bookmarks', { method: 'POST', body: { itemType, itemId } });
      return r.bookmark.id;
    },
    onSuccess: (saved) => {
      qc.setQueryData(statusKey, saved);
      if (guest) { qc.invalidateQueries({ queryKey: ['guest-saves'] }); return; }
      if (itemType === 'article' && saved && canUseOffline()) {
        const article = qc.getQueryData(['article', itemId]);
        if (article) cacheArticle(article, { pinned: true });
      }
      qc.invalidateQueries({ queryKey: ['me', user?.id, 'bookmarks'] });
    },
  });
  return { bookmarked: !!status.data, toggle: () => toggle.mutate(), busy: toggle.isPending, error: toggle.error };
}

/**
 * The signed-in reader's own rating of an article (null until they rate it), and a
 * save that replaces it. Ratings are private: only the editorial team sees them.
 */
export function useArticleFeedback(articleId) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const key = ['me', user?.id, 'feedback', articleId];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api(`/me/feedback/articles/${articleId}`, { signal }).then((r) => r.feedback),
    enabled: !!articleId && !!user?.id && !user?.offline,
  });
  const save = useMutation({
    mutationFn: (body) => api(`/me/feedback/articles/${articleId}`, { method: 'PUT', body }).then((r) => r.feedback),
    onSuccess: (feedback) => qc.setQueryData(key, feedback),
  });
  return { feedback: query.data, isLoading: query.isLoading, save };
}

export const useGuestSaves = () => useQuery({ queryKey: ['guest-saves'], queryFn: listGuestSaves });
export const useGuestQuiz = (quizId) => useQuery({ queryKey: ['guest-quiz', quizId], queryFn: () => getGuestQuiz(quizId), enabled: !!quizId });

export const useBillingPlans = () => useQuery({ queryKey: ['billing-plans'], queryFn: () => api('/billing/plans'), staleTime: 10 * 60 * 1000 });
export const useBillingStatus = () => useMeQuery(['billing-status'], '/billing/status');
export const useInsights = () => useMeQuery(['insights'], '/me/insights', { retry: (n, err) => err?.status !== 403 && n < 2 });

export const useRelated = (id) => useQuery({
  queryKey: ['related', id],
  queryFn: ({ signal }) => api(`/articles/${id}/related`, { signal }).then((r) => r.items),
  enabled: !!id,
  staleTime: 5 * 60 * 1000,
  retry: false,
});

/** The latest weekly mock test (404 until the first one is published). */
export function useMockCurrent() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['quiz', 'mock-current', user?.id],
    queryFn: ({ signal }) => api('/quizzes/mock/current', { signal }),
    retry: (count, err) => err.status !== 404 && count < 2,
  });
}

/** Today's audio briefing script (Premium). Refetched when the language changes. */
export const useBriefing = () => useQuery({
  queryKey: ['briefing'],
  queryFn: ({ signal }) => api('/briefing/today', { signal }),
  retry: (n, err) => err?.status !== 403 && n < 2,
  staleTime: 5 * 60 * 1000,
});
