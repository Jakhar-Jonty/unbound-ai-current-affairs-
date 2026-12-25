import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useMeta, useTodayFacts } from '../lib/queries';
import { useT } from '../lib/i18n';
import { tap } from '../lib/haptics';
import { useTheme, spacing, radius } from '../theme';
import { Card, SectionTitle, T } from './ui';

/** Today's date (YYYY-MM-DD) and weekday in India, whatever the phone's timezone. */
function indiaToday(now = new Date()) {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(now);
  return { date, weekday };
}

/** The exam to count down to: the first upcoming one the user picked (UPSC if they picked none). */
export function pickExam(examDates, exams) {
  const list = Array.isArray(examDates) ? examDates : [];
  const wanted = exams?.length ? exams : ['upsc'];
  return list.find((e) => wanted.includes(e.exam)) || null;
}

/** "UPSC Prelims 2027 · 142 days to go". Hidden until an admin sets exam dates. */
export function ExamCountdown({ exams }) {
  const c = useTheme();
  const { t, lang } = useT();
  const { data } = useMeta();
  const exam = pickExam(data?.examDates, exams);
  if (!exam) return null;
  const days = Math.round((Date.parse(exam.date) - Date.parse(indiaToday().date)) / 86400000);
  if (days < 0) return null;
  const name = (lang === 'hi' && exam.nameHi) || exam.name;
  const line = days === 0 ? t('countdown.today') : days === 1 ? t('countdown.tomorrow') : t('countdown.days', { n: days });
  return (
    <View
      accessible
      accessibilityLabel={days > 1 ? t('countdown.label', { name, n: days }) : `${name}. ${line}`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginBottom: spacing.md, paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface }}
    >
      <Ionicons name="flag" size={18} color={c.accent} />
      <T variant="small" style={{ flex: 1, fontWeight: '600' }} numberOfLines={1}>{name}</T>
      {days > 1 ? (
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
          <T variant="heading" style={{ fontWeight: '800' }}>{days}</T>
          <T variant="small" color="textSecondary" numberOfLines={1}>{lang === 'hi' ? 'दिन बाकी' : 'days to go'}</T>
        </View>
      ) : <T variant="small" style={{ fontWeight: '700' }} numberOfLines={1}>{line}</T>}
    </View>
  );
}

/** "Today in 5 facts": swipeable cards, each linking to its article. */
export function TodayFacts({ exams }) {
  const c = useTheme();
  const { t, lang } = useT();
  const { data } = useTodayFacts({ exams });
  const [width, setWidth] = useState(0);
  const [index, setIndex] = useState(0);
  const facts = data?.facts || [];
  if (facts.length < 3) return null;
  const gap = spacing.sm;
  const cardWidth = Math.max(0, width - spacing.xl);
  return (
    <View style={{ marginBottom: spacing.md }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <SectionTitle>{t('facts.title')}</SectionTitle>
      {lang === 'hi' && data.lang === 'en' ? <T variant="small" color="textSecondary" style={{ marginBottom: spacing.sm }}>{t('facts.english')}</T> : null}
      {width ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          snapToInterval={cardWidth + gap}
          decelerationRate="fast"
          disableIntervalMomentum
          accessibilityHint={t('facts.swipe')}
          scrollEventThrottle={32}
          onScroll={(e) => setIndex(Math.max(0, Math.min(facts.length - 1, Math.round(e.nativeEvent.contentOffset.x / (cardWidth + gap)))))}
          contentContainerStyle={{ gap, paddingRight: spacing.xl - gap }}
        >
          {facts.map((f, i) => (
            <Pressable
              key={`${f.articleId}-${i}`}
              accessibilityRole="button"
              accessibilityLabel={`${t('facts.of', { i: i + 1, n: facts.length })}. ${f.text}. ${t('facts.from', { title: f.title })}`}
              onPress={() => { tap(); router.push(`/article/${f.articleId}`); }}
              style={({ pressed }) => ({ width: cardWidth, minHeight: 168, padding: spacing.lg, borderRadius: radius.lg, backgroundColor: c.inverse, justifyContent: 'space-between', opacity: pressed ? 0.85 : 1 })}
            >
              <View>
                <View style={{ alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: c.accent }}>
                  <T variant="caption" color={c.onAccent} style={{ fontWeight: '800' }} numberOfLines={1}>{t('facts.of', { i: i + 1, n: facts.length })}</T>
                </View>
                <T variant="heading" color={c.onInverse} style={{ marginTop: spacing.sm, lineHeight: 26 }}>{f.text}</T>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, marginTop: spacing.md }}>
                <T variant="small" color={c.onInverse} style={{ flex: 1, opacity: 0.75 }} numberOfLines={1}>{t('facts.from', { title: f.title })}</T>
                <Ionicons name="arrow-forward" size={16} color={c.onInverse} style={{ opacity: 0.75 }} />
              </View>
            </Pressable>
          ))}
        </ScrollView>
      ) : <View style={{ height: 168 }} />}
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: spacing.sm }} importantForAccessibility="no-hide-descendants">
        {facts.map((_, i) => (
          <View key={i} style={{ width: i === index ? 16 : 6, height: 6, borderRadius: 3, backgroundColor: i === index ? c.accent : c.border }} />
        ))}
      </View>
    </View>
  );
}

/** On Sundays (India time): a card that opens the weekly recap. */
export function WeeklyRecapCard() {
  const c = useTheme();
  const { t } = useT();
  if (indiaToday().weekday !== 'Sun') return null;
  return (
    <Card
      onPress={() => router.push('/recap')}
      accessibilityLabel={`${t('recap.cardTitle')}. ${t('recap.cardSub')}`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: spacing.md, borderColor: c.accent }}
    >
      <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name="calendar" size={22} color={c.text} />
      </View>
      <View style={{ flex: 1 }}>
        <T variant="heading">{t('recap.cardTitle')}</T>
        <T variant="small" color="textSecondary" style={{ marginTop: 2 }}>{t('recap.cardSub')}</T>
      </View>
      <Ionicons name="chevron-forward" size={20} color={c.textMuted} />
    </Card>
  );
}
