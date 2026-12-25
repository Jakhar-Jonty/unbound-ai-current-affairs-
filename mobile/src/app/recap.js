import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { useWeekTop } from '../lib/queries';
import { useMyExams } from '../lib/subjects-pref';
import { useT } from '../lib/i18n';
import { useTheme, spacing } from '../theme';
import { ArticleMeta } from '../components/ArticleCard';
import MockCard from '../components/MockCard';
import { Card, Empty, ErrorView, Loading, Screen, SectionTitle, T } from '../components/ui';

/** Weekly recap: the week's most important stories, then the weekly mock test. */
export default function Recap() {
  const c = useTheme();
  const { t } = useT();
  const { exams } = useMyExams();
  const { data, isLoading, error, refetch } = useWeekTop({ exams });
  if (isLoading) return <Loading />;
  if (error) return <ErrorView error={error} onRetry={refetch} />;
  const items = data || [];
  return (
    <Screen edges={[]}>
      <T color="textSecondary">{t('recap.intro')}</T>
      {!items.length ? <Empty icon="calendar-outline" title={t('recap.empty')} /> : (
        <Card style={{ paddingVertical: spacing.xs, marginTop: spacing.lg }}>
          {items.map((a, i) => (
            <Pressable
              key={a.id}
              accessibilityRole="button"
              accessibilityLabel={`${i + 1}. ${a.title}`}
              onPress={() => router.push(`/article/${a.id}`)}
              style={({ pressed }) => ({ flexDirection: 'row', gap: spacing.md, paddingVertical: spacing.md, borderTopWidth: i ? 1 : 0, borderTopColor: c.border, opacity: pressed ? 0.7 : 1 })}
            >
              <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: i < 3 ? c.accent : c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
                <T variant="small" style={{ fontWeight: '800', color: i < 3 ? c.onAccent : c.text }}>{i + 1}</T>
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <ArticleMeta article={a} noBadge />
                <T variant="heading" numberOfLines={2}>{a.title}</T>
              </View>
            </Pressable>
          ))}
        </Card>
      )}
      <SectionTitle>{t('recap.testYourself')}</SectionTitle>
      <MockCard />
    </Screen>
  );
}
