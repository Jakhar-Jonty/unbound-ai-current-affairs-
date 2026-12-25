import { View } from 'react-native';
import { router } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useAuth } from '../lib/auth';
import { useMockCurrent } from '../lib/queries';
import { formatDate } from '../lib/format';
import { useT } from '../lib/i18n';
import { useTheme, spacing } from '../theme';
import { Button, Card, T } from './ui';

/** This week's mock test: start, resume, or your marks and rank. */
export default function MockCard() {
  const c = useTheme();
  const { t } = useT();
  const { signedIn } = useAuth();
  const { data, error, isLoading } = useMockCurrent();
  if (isLoading) return null;
  const header = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
      <Ionicons name="ribbon" size={18} color={c.accent} />
      <T variant="caption" numberOfLines={1} color="textSecondary">{t('mock.label')}</T>
    </View>
  );
  if (error) {
    return <Card style={{ marginTop: spacing.md }}>{header}<T variant="small" color="textSecondary" style={{ marginTop: spacing.sm }}>{t('mock.notYet')}</T></Card>;
  }
  const q = data.quiz;
  const done = data.myAttempt;
  const minutes = Math.round((q.durationSeconds || 0) / 60);
  return (
    <Card style={{ marginTop: spacing.md, borderColor: c.accent }}>
      {header}
      <T variant="heading" style={{ marginTop: spacing.sm }}>{formatDate(q.week || q.publishedAt)}</T>
      {done ? (
        <>
          <T style={{ marginTop: spacing.xs }}>{t('mock.yourMarks', { marks: done.marks, max: done.maxMarks })}</T>
          <Button title={t('mock.seeResult')} variant="outline" onPress={() => router.push(`/result/${done.id}`)} style={{ marginTop: spacing.md, alignSelf: 'flex-start' }} />
        </>
      ) : (
        <>
          <T variant="small" color="textSecondary" style={{ marginTop: spacing.xs }}>{t('mock.summary', { n: q.questionCount, m: minutes })}</T>
          <Button
            title={data.timer ? t('mock.resume') : t('mock.start')}
            icon="timer-outline"
            onPress={() => router.push(signedIn ? `/quiz/${q.id}` : '/login')}
            style={{ marginTop: spacing.md, alignSelf: 'flex-start' }}
          />
        </>
      )}
    </Card>
  );
}
