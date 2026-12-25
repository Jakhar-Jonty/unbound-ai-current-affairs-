import { View } from 'react-native';
import { router } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTheme, spacing, radius } from '../theme';
import { useGuestQuiz, useTodayQuiz } from '../lib/queries';
import { useAuth } from '../lib/auth';
import { Button, Card, T } from './ui';
import { useT } from '../lib/i18n';

/** One-line version of the card, for the home screen when there's nothing to start. */
function QuizRow({ icon, title, subtitle, onPress, action }) {
  const c = useTheme();
  return (
    <Card
      onPress={onPress}
      accessibilityLabel={[title, subtitle].filter(Boolean).join('. ')}
      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md, marginBottom: spacing.sm }}
    >
      <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name={icon} size={18} color={c.text} />
      </View>
      <View style={{ flex: 1 }}>
        <T variant="heading" numberOfLines={1}>{title}</T>
        {subtitle ? <T variant="small" color="textSecondary" numberOfLines={2} style={{ marginTop: 1 }}>{subtitle}</T> : null}
      </View>
      {action || (onPress ? <Ionicons name="chevron-forward" size={20} color={c.textMuted} /> : null)}
    </Card>
  );
}

/**
 * "Today's quiz" call to action, inverted (black on light, ivory on dark) to stand out.
 * `compact` (home screen): once the quiz is done, or before it's out, it shrinks to one
 * line so the day's stories come first; the big card stays for starting the quiz.
 */
export default function TodayQuizCard({ compact = false }) {
  const c = useTheme();
  const { data, isLoading, error, refetch } = useTodayQuiz();
  const { user } = useAuth();
  const { t } = useT();
  const guest = !user?.id;
  const { data: guestDone } = useGuestQuiz(guest ? data?.quiz?.id : null);

  if (compact) {
    if (isLoading) return null;
    if (error?.status === 404) return <QuizRow icon="time-outline" title={t('quizCard.onItsWay')} subtitle={t('quizCard.onItsWayShort')} />;
    if (error) {
      return <QuizRow icon="flash-outline" title={t('quizCard.couldNotLoad')} action={<Button title={t('common.tryAgain')} variant="outline" onPress={() => refetch()} />} />;
    }
    const doneCompact = data.myAttempt || (guestDone ? { ...guestDone.result, id: 'guest', guest: true } : null);
    if (doneCompact) {
      return (
        <QuizRow
          icon="checkmark-circle"
          title={t('quizCard.scoredShort', { score: doneCompact.score, total: doneCompact.total })}
          subtitle={doneCompact.guest ? t('quizCard.guestDoneShort') : t('quizCard.review')}
          onPress={() => router.push(doneCompact.guest ? `/result/guest?quiz=${data.quiz.id}` : `/result/${doneCompact.id}`)}
        />
      );
    }
  }

  let body;
  if (isLoading) {
    body = <T color={c.onInverse}>{t('quizCard.loading')}</T>;
  } else if (error?.status === 404) {
    body = (
      <>
        <T variant="title" color={c.onInverse}>{t('quizCard.onItsWay')}</T>
        <T variant="small" color={c.onInverse} style={{ opacity: 0.8, marginTop: spacing.xs }}>{t('quizCard.onItsWayMessage')}</T>
      </>
    );
  } else if (error) {
    body = (
      <>
        <T variant="heading" color={c.onInverse}>{t('quizCard.couldNotLoad')}</T>
        <Button title={t('common.tryAgain')} variant="primary" onPress={() => refetch()} style={{ marginTop: spacing.md, alignSelf: 'flex-start' }} />
      </>
    );
  } else {
    const done = data.myAttempt || (guestDone ? { ...guestDone.result, id: 'guest', guest: true } : null);
    body = (
      <>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.accent }} />
          <T variant="caption" color={c.onInverse} numberOfLines={1}>{t('quizCard.label')}</T>
        </View>
        <T variant="title" color={c.onInverse} style={{ marginTop: spacing.sm }}>
          {done ? t('quizCard.scored', { score: done.score, total: done.total }) : t('quizCard.fromNews', { n: data.quiz.questionCount })}
        </T>
        <T variant="small" color={c.onInverse} style={{ opacity: 0.8, marginTop: spacing.xs }}>
          {done?.guest ? t('quizCard.guestDone') : done ? t('quizCard.reviewHint') : t('quizCard.startHint')}
        </T>
        <Button
          title={done ? t('quizCard.review') : t('quizCard.start')}
          icon={done ? 'reader-outline' : 'play'}
          onPress={() => router.push(done ? (done.guest ? `/result/guest?quiz=${data.quiz.id}` : `/result/${done.id}`) : `/quiz/${data.quiz.id}`)}
          style={{ marginTop: spacing.lg, alignSelf: 'flex-start' }}
        />
      </>
    );
  }

  return (
    <Card style={{ backgroundColor: c.inverse, borderColor: c.inverse, borderRadius: radius.lg, marginBottom: spacing.sm }}>
      <Ionicons name="flash" size={22} color={c.accent} style={{ position: 'absolute', right: spacing.lg, top: spacing.lg }} />
      {body}
    </Card>
  );
}
