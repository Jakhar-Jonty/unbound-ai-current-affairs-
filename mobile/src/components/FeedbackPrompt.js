import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, TextInput, View } from 'react-native';
import { usePathname } from 'expo-router';
import Constants from 'expo-constants';
import Ionicons from '@expo/vector-icons/Ionicons';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useMeta } from '../lib/queries';
import { noteAppOpened, notePromptShown, optOutOfPrompt, shouldShowPrompt } from '../lib/feedbackPrompt';
import { tap } from '../lib/haptics';
import { errorText, useT } from '../lib/i18n';
import { useTheme, spacing, radius, type } from '../theme';
import { Button, T } from './ui';

/**
 * The occasional "How useful is Unbound Daily for your preparation?" popup. Shown to
 * signed-in users when they come back from reading an article, if the server has it
 * switched on and the rules in lib/feedbackPrompt allow it. Answers are saved as an
 * "app" suggestion with a rating.
 */
export default function FeedbackPrompt() {
  const c = useTheme();
  const { t, lang } = useT();
  const { user } = useAuth();
  const { data: meta } = useMeta();
  const pathname = usePathname();
  const previous = useRef(pathname);
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);

  useEffect(() => { noteAppOpened(); }, []);

  // Leaving an article screen is the moment to ask.
  useEffect(() => {
    const from = previous.current;
    previous.current = pathname;
    if (!from?.startsWith('/article/') || pathname.startsWith('/article/')) return undefined;
    if (!user?.id || user.offline) return undefined;
    let cancelled = false;
    shouldShowPrompt(meta?.feedbackPrompt).then((show) => {
      if (!show || cancelled) return;
      notePromptShown();
      setRating(0); setComment(''); setError(null); setSent(false);
      setOpen(true);
    });
    return () => { cancelled = true; };
  }, [pathname, user, meta]);

  const close = () => setOpen(false);

  const send = async () => {
    setBusy(true); setError(null);
    try {
      await api('/me/suggestions', {
        method: 'POST',
        body: {
          kind: 'app', rating, lang,
          ...(comment.trim() ? { message: comment.trim() } : {}),
          appVersion: Constants.expoConfig?.version,
          platform: ['android', 'ios', 'web'].includes(Platform.OS) ? Platform.OS : undefined,
        },
      });
      setSent(true);
      setTimeout(close, 1500);
    } catch (err) {
      setError(errorText(err, t));
    } finally {
      setBusy(false);
    }
  };

  const labels = t('fb.labels').split('|');
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: spacing.lg }} onPress={close} accessibilityLabel={t('common.close')}>
          {/* Taps inside the card don't close it. */}
          <Pressable onPress={() => {}} accessible={false} style={{ backgroundColor: c.background, borderRadius: radius.lg, padding: spacing.lg }}>
            {sent ? (
              <View style={{ alignItems: 'center', paddingVertical: spacing.lg }}>
                <Ionicons name="checkmark-circle" size={48} color={c.accent} />
                <T variant="heading" style={{ marginTop: spacing.sm, textAlign: 'center' }}>{t('fp.thanks')}</T>
              </View>
            ) : (
              <>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
                  <T variant="title" style={{ flex: 1 }}>{t('fp.title')}</T>
                  <Pressable onPress={close} hitSlop={12} accessibilityRole="button" accessibilityLabel={t('common.close')}>
                    <Ionicons name="close" size={24} color={c.textSecondary} />
                  </Pressable>
                </View>
                <T variant="small" color="textSecondary" style={{ marginTop: spacing.xs }}>{t('fp.subtitle')}</T>
                <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.lg }} accessibilityRole="radiogroup">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Pressable key={n} onPress={() => { tap(); setRating(n); }} hitSlop={6} accessibilityRole="radio" accessibilityState={{ checked: rating === n }} accessibilityLabel={t('fb.star', { n })}>
                      <Ionicons name={n <= rating ? 'star' : 'star-outline'} size={36} color={n <= rating ? c.accent : c.textMuted} />
                    </Pressable>
                  ))}
                </View>
                <T variant="small" color="textSecondary" style={{ marginTop: spacing.xs, minHeight: 20 }}>{rating ? labels[rating - 1] : ' '}</T>
                {rating ? (
                  <TextInput
                    value={comment}
                    onChangeText={setComment}
                    placeholder={rating <= 3 ? t('fp.placeholderLow') : t('fp.placeholderHigh')}
                    placeholderTextColor={c.textMuted}
                    accessibilityLabel={t('fb.comment')}
                    multiline
                    maxLength={2000}
                    textAlignVertical="top"
                    underlineColorAndroid="transparent"
                    style={[type.body, { backgroundColor: 'transparent', minHeight: 80, marginTop: spacing.sm, borderWidth: 1, borderColor: c.borderStrong, borderRadius: radius.md, padding: spacing.md, color: c.text }]}
                  />
                ) : null}
                {error ? <T variant="small" color="incorrect" style={{ marginTop: spacing.sm }}>{error}</T> : null}
                <Button title={t('fb.send')} onPress={send} loading={busy} disabled={!rating} style={{ marginTop: spacing.lg }} />
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing.md }}>
                  <T variant="small" numberOfLines={1} accessibilityRole="button" onPress={close} style={{ padding: spacing.xs, fontWeight: '600' }}>{t('common.notNow')}</T>
                  <T variant="small" color="textSecondary" accessibilityRole="button" onPress={() => { optOutOfPrompt(); close(); }} style={{ padding: spacing.xs }}>{t('fp.never')}</T>
                </View>
              </>
            )}
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}
