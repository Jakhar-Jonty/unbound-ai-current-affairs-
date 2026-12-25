import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import * as Speech from 'expo-speech';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useBriefing } from '../lib/queries';
import { API_URL } from '../lib/api';
import { errorText, useT } from '../lib/i18n';
import { tap } from '../lib/haptics';
import { useTheme, spacing, radius } from '../theme';
import { PremiumGate, isPremiumError } from '../components/Premium';
import LanguageSwitch from '../components/LanguageSwitch';
import { Card, Empty, ErrorView, Loading, Screen, T } from '../components/ui';

const SPEEDS = [0.9, 1, 1.25];
const LOAD_TIMEOUT_MS = 15000;

/**
 * Daily audio briefing. When the server has voiced today's script, it plays that MP3
 * (natural voice, same for everyone). Otherwise the phone's own text-to-speech reads
 * the script, part by part.
 */
export default function Briefing() {
  const { t, lang } = useT();
  const { data, isLoading, error, refetch } = useBriefing();
  // If the audio file fails to load, fall back to the phone's voice for this language.
  const [audioFailedFor, setAudioFailedFor] = useState(null);

  if (isLoading) return <Loading />;
  if (isPremiumError(error)) return <Screen edges={[]}><PremiumGate message={errorText(error, t)} /></Screen>;
  if (error) return <ErrorView error={error} onRetry={refetch} />;

  const useAudio = !!data.audio?.url && audioFailedFor !== data.audio.url;
  return useAudio
    ? <AudioBriefing key={data.audio.url} data={data} onFail={() => setAudioFailedFor(data.audio.url)} />
    : <SpeechBriefing key={lang} data={data} audioFailed={!!data.audio?.url} />;
}

const fmt = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Player for the voiced MP3: chapters per story, seek bar, speed without stopping. */
function AudioBriefing({ data, onFail }) {
  const c = useTheme();
  const { t } = useT();
  const player = useAudioPlayer({ uri: `${API_URL}${data.audio.url}` }, { updateInterval: 250 });
  const status = useAudioPlayerStatus(player);
  const [speed, setSpeed] = useState(1);
  const [barWidth, setBarWidth] = useState(0);

  useEffect(() => { setAudioModeAsync({ playsInSilentMode: true }).catch(() => {}); }, []);
  // A file that never loads (bad network, expired link) falls back to the phone's voice.
  useEffect(() => {
    if (status.isLoaded) return undefined;
    const timer = setTimeout(onFail, LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [status.isLoaded, onFail]);
  useEffect(() => {
    if (status.didJustFinish) { player.pause(); player.seekTo(0).catch(() => {}); }
  }, [status.didJustFinish, player]);

  const duration = status.duration || data.audio.durationSec || 0;
  const now = status.currentTime || 0;
  // Chapter starts: intro at 0, each story, then the recap.
  const starts = [0, ...data.items.map((it) => it.start ?? 0), data.audio.outroStart ?? duration];
  let current = 0;
  starts.forEach((s, i) => { if (now + 0.25 >= s) current = i; });
  const storyIndex = current >= 1 && current <= data.items.length ? current : null;
  const title = storyIndex ? data.items[storyIndex - 1].title : current === 0 ? t('brief.introPart') : t('brief.outroPart');

  const seek = (sec) => { player.seekTo(Math.max(0, Math.min(duration, sec))).catch(() => {}); };
  const jump = (i) => {
    tap();
    const target = Math.max(0, Math.min(starts.length - 1, i));
    seek(starts[target]);
    if (!status.playing) player.play();
  };
  const toggle = () => {
    tap();
    if (status.playing) player.pause();
    else player.play();
  };
  const changeSpeed = (s) => {
    tap();
    setSpeed(s);
    player.setPlaybackRate(s, 'high');
  };
  const back = () => {
    // Previous: start of this chapter, or the one before if we're just past its start.
    jump(now - starts[current] > 3 ? current : current - 1);
  };

  return (
    <Screen edges={[]}>
      <T color="textSecondary">{t('brief.introAudio')}</T>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.lg }}>
        <LanguageSwitch />
        <T variant="small" color="textSecondary" numberOfLines={1}>{t('brief.minutes', { n: data.minutes })}</T>
      </View>

      <Card style={{ marginTop: spacing.lg, backgroundColor: c.inverse, borderColor: c.inverse, alignItems: 'center', paddingVertical: spacing.xl }}>
        <T variant="caption" color={c.onInverse} style={{ alignSelf: 'stretch', textAlign: 'center', opacity: 0.8 }}>
          {storyIndex ? t('brief.storyOf', { i: storyIndex, n: data.items.length }) : t('titles.briefing').toUpperCase()}
        </T>
        <T variant="heading" color={c.onInverse} style={{ alignSelf: 'stretch', marginTop: spacing.sm, textAlign: 'center', minHeight: 54 }} numberOfLines={3}>
          {status.isLoaded ? title : t('brief.loading')}
        </T>

        {/* Seek bar: tap anywhere on it to jump there. */}
        <Pressable
          accessibilityRole="adjustable"
          accessibilityLabel={t('brief.position')}
          accessibilityValue={{ text: `${fmt(now)} / ${fmt(duration)}` }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => seek(now + (e.nativeEvent.actionName === 'increment' ? 15 : -15))}
          onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)}
          onPress={(e) => { if (barWidth && duration) seek((e.nativeEvent.locationX / barWidth) * duration); }}
          hitSlop={{ top: 12, bottom: 12 }}
          style={{ alignSelf: 'stretch', marginTop: spacing.lg, height: 18, justifyContent: 'center' }}
        >
          <View style={{ height: 4, borderRadius: 2, backgroundColor: 'rgba(128,128,128,0.4)' }}>
            <View style={{ height: 4, borderRadius: 2, backgroundColor: c.accent, width: duration ? `${Math.min(100, (now / duration) * 100)}%` : 0 }} />
            {duration ? starts.slice(1, -1).map((s, i) => (
              <View key={i} style={{ position: 'absolute', left: `${(s / duration) * 100}%`, top: -2, width: 2, height: 8, backgroundColor: c.onInverse, opacity: 0.6 }} />
            )) : null}
          </View>
        </Pressable>
        <View style={{ alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 }}>
          <T variant="caption" color={c.onInverse} style={{ opacity: 0.8 }}>{fmt(now)}</T>
          <T variant="caption" color={c.onInverse} style={{ opacity: 0.8 }}>{fmt(duration)}</T>
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xl, marginTop: spacing.md }}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('brief.prev')} hitSlop={10} onPress={back}>
            <Ionicons name="play-skip-back" size={28} color={c.onInverse} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={status.playing ? t('brief.pause') : t('brief.play')} onPress={toggle} disabled={!status.isLoaded}
            style={{ width: 68, height: 68, borderRadius: 34, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center', opacity: status.isLoaded ? 1 : 0.6 }}>
            <Ionicons name={status.playing ? 'pause' : 'play'} size={32} color={c.onAccent} style={status.playing ? null : { marginLeft: 4 }} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t('brief.next')} hitSlop={10} onPress={() => jump(current + 1)}>
            <Ionicons name="play-skip-forward" size={28} color={c.onInverse} />
          </Pressable>
        </View>
        <SpeedPicker speed={speed} onChange={changeSpeed} />
      </Card>

      <StoryList
        items={data.items}
        currentIndex={storyIndex ? storyIndex - 1 : -1}
        playing={status.playing}
        onPick={(i) => jump(i + 1)}
        onRead={(id) => { player.pause(); router.push(`/article/${id}`); }}
      />
    </Screen>
  );
}

/** Phone text-to-speech: reads the intro, each story and the outro one after another. */
function SpeechBriefing({ data, audioFailed }) {
  const c = useTheme();
  const { t, lang } = useT();
  const [current, setCurrent] = useState(0); // index into parts
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [noHindiVoice, setNoHindiVoice] = useState(false);
  const session = useRef(0); // ignores callbacks from speech that was stopped

  const parts = data.items.length ? [
    { key: 'intro', title: t('brief.introPart'), text: data.intro },
    ...data.items.map((it) => ({ key: String(it.articleId), title: it.title, text: it.text, articleId: it.articleId })),
    { key: 'outro', title: t('brief.outroPart'), text: data.outro },
  ] : [];

  // Warn when the phone has no Hindi voice (the text would be read badly).
  useEffect(() => {
    if (lang !== 'hi' || Platform.OS === 'web') return undefined;
    let alive = true;
    Speech.getAvailableVoicesAsync()
      .then((voices) => { if (alive) setNoHindiVoice(!voices.some((v) => String(v.language).toLowerCase().startsWith('hi'))); })
      .catch(() => {});
    return () => { alive = false; };
  }, [lang]);

  const stop = useCallback(() => { session.current += 1; Speech.stop(); }, []);
  useEffect(() => stop, [stop]); // stop speaking when leaving the screen

  function speakFrom(i, rate = speed) {
    if (!parts[i]) { setPlaying(false); setCurrent(0); return; }
    const mine = ++session.current;
    Speech.stop();
    setCurrent(i);
    setPlaying(true);
    Speech.speak(parts[i].text, {
      language: lang === 'hi' ? 'hi-IN' : 'en-IN',
      rate,
      onDone: () => { if (session.current === mine) speakFrom(i + 1, rate); },
      onError: () => { if (session.current === mine) setPlaying(false); },
    });
  }

  const toggle = () => {
    tap();
    if (playing) { stop(); setPlaying(false); } else speakFrom(current);
  };
  const jump = (i) => { tap(); speakFrom(Math.max(0, Math.min(parts.length - 1, i))); };
  // Phone voices can't change speed mid-sentence: restart the current part at the new speed.
  const changeSpeed = (s) => {
    tap();
    setSpeed(s);
    if (playing) speakFrom(current, s);
  };

  const storyIndex = current >= 1 && current <= data.items.length ? current : null;

  return (
    <Screen edges={[]}>
      <T color="textSecondary">{t('brief.intro')}</T>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.lg }}>
        <LanguageSwitch />
        {parts.length ? <T variant="small" color="textSecondary" numberOfLines={1}>{t('brief.minutes', { n: data.minutes })}</T> : null}
      </View>
      {audioFailed ? (
        <Card style={{ marginTop: spacing.lg, backgroundColor: c.accentSoft, borderColor: 'transparent' }}>
          <T variant="small">{t('brief.audioFailed')}</T>
        </Card>
      ) : null}
      {noHindiVoice ? (
        <Card style={{ marginTop: spacing.lg, backgroundColor: c.accentSoft, borderColor: 'transparent' }}>
          <T variant="small">{t('brief.noHindiVoice')}</T>
        </Card>
      ) : null}

      {!parts.length ? (
        <Empty icon="headset-outline" title={t('brief.empty')} message={lang === 'hi' ? t('brief.emptyHi') : undefined} />
      ) : (
        <>
          <Card style={{ marginTop: spacing.lg, backgroundColor: c.inverse, borderColor: c.inverse, alignItems: 'center', paddingVertical: spacing.xl }}>
            <T variant="caption" color={c.onInverse} style={{ alignSelf: 'stretch', textAlign: 'center', opacity: 0.8 }}>
              {storyIndex ? t('brief.storyOf', { i: storyIndex, n: data.items.length }) : t('titles.briefing').toUpperCase()}
            </T>
            <T variant="heading" color={c.onInverse} style={{ alignSelf: 'stretch', marginTop: spacing.sm, textAlign: 'center' }} numberOfLines={3}>
              {parts[current]?.title || t('brief.introPart')}
            </T>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xl, marginTop: spacing.lg }}>
              <Pressable accessibilityRole="button" accessibilityLabel={t('brief.prev')} hitSlop={10} onPress={() => jump(current - 1)}>
                <Ionicons name="play-skip-back" size={28} color={c.onInverse} />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={playing ? t('brief.pause') : t('brief.play')} onPress={toggle}
                style={{ width: 68, height: 68, borderRadius: 34, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name={playing ? 'pause' : 'play'} size={32} color={c.onAccent} style={playing ? null : { marginLeft: 4 }} />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={t('brief.next')} hitSlop={10} onPress={() => jump(current + 1)}>
                <Ionicons name="play-skip-forward" size={28} color={c.onInverse} />
              </Pressable>
            </View>
            <SpeedPicker speed={speed} onChange={changeSpeed} />
          </Card>

          <StoryList
            items={data.items}
            currentIndex={storyIndex ? storyIndex - 1 : -1}
            playing={playing}
            onPick={(i) => jump(i + 1)}
            onRead={(id) => { stop(); setPlaying(false); router.push(`/article/${id}`); }}
          />
        </>
      )}
    </Screen>
  );
}

function SpeedPicker({ speed, onChange }) {
  const c = useTheme();
  const { t } = useT();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.lg }}>
      <T variant="caption" color={c.onInverse} style={{ opacity: 0.8 }}>{t('brief.speed').toUpperCase()}</T>
      {SPEEDS.map((s) => (
        <Pressable key={s} accessibilityRole="radio" accessibilityState={{ checked: speed === s }} onPress={() => onChange(s)}
          style={{ paddingHorizontal: spacing.md, paddingVertical: 4, borderRadius: radius.pill, borderWidth: 1, borderColor: speed === s ? c.accent : 'rgba(128,128,128,0.4)', backgroundColor: speed === s ? c.accent : 'transparent' }}>
          <T variant="small" style={{ fontWeight: '700', color: speed === s ? c.onAccent : c.onInverse }}>{s}×</T>
        </Pressable>
      ))}
    </View>
  );
}

function StoryList({ items, currentIndex, playing, onPick, onRead }) {
  const c = useTheme();
  const { t } = useT();
  return items.map((it, i) => {
    const on = currentIndex === i;
    return (
      <Card key={String(it.articleId)} onPress={() => onPick(i)} accessibilityLabel={`${t('brief.storyOf', { i: i + 1, n: items.length })}: ${it.title}`}
        style={{ marginTop: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderColor: on ? c.accent : c.border }}>
        <Ionicons name={on && playing ? 'volume-high' : 'radio-button-off'} size={20} color={on ? c.accent : c.textMuted} />
        <T variant="small" style={{ flex: 1, fontWeight: on ? '700' : '400' }} numberOfLines={2}>{it.title}</T>
        <Pressable accessibilityRole="link" accessibilityLabel={t('brief.read')} hitSlop={8} onPress={() => onRead(it.articleId)}>
          <Ionicons name="newspaper-outline" size={20} color={c.text} />
        </Pressable>
      </Card>
    );
  });
}
