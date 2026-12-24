import { useState } from 'react';
import { Platform, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import Constants from 'expo-constants';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { errorText, useT } from '../../lib/i18n';
import { useTheme, spacing, radius, type } from '../../theme';
import SignInPrompt from '../../components/SignInPrompt';
import { Button, Screen, T, Tag } from '../../components/ui';

const KINDS = ['idea', 'problem', 'content', 'other'];
const MAX = 2000;

/** Suggestion box: a signed-in user sends the team an idea, a problem or anything else. */
export default function Suggest() {
  const c = useTheme();
  const { t, lang } = useT();
  const { user } = useAuth();
  const [kind, setKind] = useState('idea');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);

  if (!user?.id) {
    return <Screen edges={[]}><SignInPrompt icon="bulb-outline" title={t('sug.title')} message={t('sug.signIn')} /></Screen>;
  }

  if (sent) {
    return (
      <Screen edges={[]}>
        <View style={{ alignItems: 'center', paddingVertical: spacing.xl }}>
          <Ionicons name="checkmark-circle" size={56} color={c.accent} />
          <T variant="title" style={{ marginTop: spacing.md, textAlign: 'center' }}>{t('sug.thanks')}</T>
          <T color="textSecondary" style={{ marginTop: spacing.sm, textAlign: 'center' }}>{t('sug.thanksSub')}</T>
        </View>
        <Button title={t('common.done')} onPress={() => router.back()} />
        <Button title={t('sug.another')} variant="ghost" onPress={() => { setMessage(''); setSent(false); }} style={{ marginTop: spacing.sm }} />
      </Screen>
    );
  }

  const send = async () => {
    setError(null);
    if (message.trim().length < 5) return setError(t('sug.tooShort'));
    setBusy(true);
    try {
      await api('/me/suggestions', {
        method: 'POST',
        body: { kind, message: message.trim(), lang, appVersion: Constants.expoConfig?.version, platform: ['android', 'ios', 'web'].includes(Platform.OS) ? Platform.OS : undefined },
      });
      setSent(true);
    } catch (err) {
      setError(errorText(err, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen edges={[]}>
      <T color="textSecondary">{t('sug.intro')}</T>
      <T variant="caption" color="textSecondary" style={{ marginTop: spacing.lg, marginBottom: spacing.sm }}>{t('sug.kind').toUpperCase()}</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }} accessibilityRole="radiogroup">
        {KINDS.map((k) => <Tag key={k} label={t(`sug.kind.${k}`)} active={kind === k} onPress={() => setKind(k)} />)}
      </View>
      <T variant="caption" color="textSecondary" style={{ marginTop: spacing.lg, marginBottom: spacing.xs }}>{t('sug.message').toUpperCase()}</T>
      <TextInput
        value={message}
        onChangeText={setMessage}
        placeholder={t(`sug.placeholder.${kind}`)}
        placeholderTextColor={c.textMuted}
        accessibilityLabel={t('sug.message')}
        multiline
        maxLength={MAX}
        textAlignVertical="top"
        underlineColorAndroid="transparent"
        style={[type.body, { backgroundColor: 'transparent', minHeight: 160, borderWidth: 1, borderColor: c.borderStrong, borderRadius: radius.md, padding: spacing.md, color: c.text }]}
      />
      <T variant="small" color="textSecondary" style={{ marginTop: spacing.xs, textAlign: 'right' }}>{message.length}/{MAX}</T>
      {error ? <T variant="small" color="incorrect" style={{ marginTop: spacing.sm }}>{error}</T> : null}
      <Button title={t('sug.send')} icon="send-outline" onPress={send} loading={busy} disabled={!message.trim()} style={{ marginTop: spacing.lg }} />
      <T variant="small" color="textSecondary" style={{ marginTop: spacing.md }}>{t('sug.privacy')}</T>
    </Screen>
  );
}
