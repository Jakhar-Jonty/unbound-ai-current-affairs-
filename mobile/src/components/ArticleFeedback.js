import { useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useArticleFeedback } from '../lib/queries';
import { useAuth } from '../lib/auth';
import { tap } from '../lib/haptics';
import { errorText, useT } from '../lib/i18n';
import { useTheme, spacing, radius, type } from '../theme';
import { Button, Card, T } from './ui';

const MAX_COMMENT = 1000;

function Stars({ value, onChange, size = 34 }) {
  const c = useTheme();
  const { t } = useT();
  return (
    <View style={{ flexDirection: 'row', gap: spacing.sm }} accessibilityRole="radiogroup">
      {[1, 2, 3, 4, 5].map((n) => (
        <Pressable
          key={n}
          onPress={() => { tap(); onChange(n); }}
          hitSlop={6}
          accessibilityRole="radio"
          accessibilityState={{ checked: value === n }}
          accessibilityLabel={t('fb.star', { n })}
        >
          <Ionicons name={n <= value ? 'star' : 'star-outline'} size={size} color={n <= value ? c.accent : c.textMuted} />
        </Pressable>
      ))}
    </View>
  );
}

/**
 * "How useful was this article?" at the end of an article: 1–5 stars and an optional
 * comment. Signed-in readers only; guests see a sign-in link. One rating per reader
 * per article, which they can change later.
 */
export default function ArticleFeedback({ articleId, offline }) {
  const c = useTheme();
  const { t, lang } = useT();
  const { user } = useAuth();
  const signedIn = !!user?.id;
  const { feedback, isLoading, save } = useArticleFeedback(signedIn && !offline ? articleId : null);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [editing, setEditing] = useState(false);
  const [justSent, setJustSent] = useState(false);

  const labels = t('fb.labels').split('|');
  const header = (
    <>
      <T variant="heading">{t('fb.title')}</T>
      <T variant="small" color="textSecondary" style={{ marginTop: spacing.xs }}>{t('fb.subtitle')}</T>
    </>
  );

  if (!signedIn) {
    return (
      <Card style={{ marginTop: spacing.xl }}>
        {header}
        <Button title={t('fb.signIn')} variant="outline" icon="log-in-outline" onPress={() => router.push('/login')} style={{ marginTop: spacing.md }} />
      </Card>
    );
  }
  if (offline || user?.offline) {
    return (
      <Card style={{ marginTop: spacing.xl }}>
        {header}
        <T variant="small" color="textSecondary" style={{ marginTop: spacing.md }}>{t('fb.offline')}</T>
      </Card>
    );
  }
  if (isLoading) return null;

  // Already rated and not editing: a short summary with an Edit link.
  if (feedback && !editing) {
    return (
      <Card style={{ marginTop: spacing.xl }}>
        {justSent ? <T variant="heading" style={{ marginBottom: spacing.sm }}>{t('fb.thanks')}</T> : <T variant="heading" style={{ marginBottom: spacing.sm }}>{t('fb.title')}</T>}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md }}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', gap: 2 }} accessibilityLabel={t('fb.yours', { n: feedback.rating })}>
              {[1, 2, 3, 4, 5].map((n) => <Ionicons key={n} name={n <= feedback.rating ? 'star' : 'star-outline'} size={20} color={n <= feedback.rating ? c.accent : c.textMuted} />)}
            </View>
            {feedback.comment ? <T variant="small" color="textSecondary" style={{ marginTop: spacing.xs }} numberOfLines={3}>{feedback.comment}</T> : null}
          </View>
          <Button title={t('fb.edit')} variant="ghost" icon="create-outline" onPress={() => { setRating(feedback.rating); setComment(feedback.comment || ''); setJustSent(false); setEditing(true); }} />
        </View>
      </Card>
    );
  }

  const send = () => save.mutate(
    { rating, comment: comment.trim() || undefined, lang },
    { onSuccess: () => { setEditing(false); setJustSent(true); } },
  );

  return (
    <Card style={{ marginTop: spacing.xl }}>
      {header}
      <View style={{ marginTop: spacing.md, alignItems: 'flex-start' }}>
        <Stars value={rating} onChange={setRating} />
        <T variant="small" color="textSecondary" style={{ marginTop: spacing.xs, minHeight: 20 }}>{rating ? labels[rating - 1] : ' '}</T>
      </View>
      {rating ? (
        <>
          <T variant="caption" color="textSecondary" style={{ marginTop: spacing.md, marginBottom: spacing.xs }}>{t('fb.comment').toUpperCase()}</T>
          <TextInput
            value={comment}
            onChangeText={setComment}
            placeholder={t('fb.placeholder')}
            placeholderTextColor={c.textMuted}
            accessibilityLabel={t('fb.comment')}
            multiline
            maxLength={MAX_COMMENT}
            textAlignVertical="top"
            underlineColorAndroid="transparent"
            style={[type.body, { backgroundColor: 'transparent', minHeight: 90, borderWidth: 1, borderColor: c.borderStrong, borderRadius: radius.md, padding: spacing.md, color: c.text }]}
          />
          {comment.length > MAX_COMMENT - 100 ? <T variant="small" color="textSecondary" style={{ marginTop: spacing.xs, textAlign: 'right' }}>{comment.length}/{MAX_COMMENT}</T> : null}
          {save.error ? <T variant="small" color="incorrect" style={{ marginTop: spacing.sm }}>{errorText(save.error, t)}</T> : null}
          <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
            <Button title={feedback ? t('fb.update') : t('fb.send')} onPress={send} loading={save.isPending} style={{ flex: 2 }} />
            {/* Android measures bold Devanagari too narrow, so a content-sized label wraps or clips
                "रद्द करें". The label here stretches to the button's full width instead. */}
            {feedback ? (
              <Pressable
                onPress={() => setEditing(false)}
                accessibilityRole="button"
                accessibilityLabel={t('common.cancel')}
                style={({ pressed }) => ({ flex: 1, minHeight: 48, justifyContent: 'center', borderWidth: 1.5, borderColor: c.borderStrong, borderRadius: radius.md, opacity: pressed ? 0.85 : 1 })}
              >
                <T variant="heading" numberOfLines={1} style={{ alignSelf: 'stretch', textAlign: 'center' }}>{t('common.cancel')}</T>
              </Pressable>
            ) : null}
          </View>
        </>
      ) : null}
    </Card>
  );
}
