/**
 * Span detail sheet (PRD FR-1.7, FR-2.2).
 *
 * Shows the raw request and response, not a prettified summary. When an agent
 * misbehaves, the question is always "what exactly did we send and what exactly
 * came back" — and any layer of interpretation between the reader and those two
 * blobs is a layer that can hide the bug.
 *
 * For a model call the readable parts — what it said, which tools it asked for,
 * its reasoning summary — are lifted out above the raw JSON, because those are
 * what you came to check; the JSON stays underneath as the source of truth.
 */

import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  SPAN_LABELS,
  radius,
  space,
  spanColor,
  taxonomyColor,
  type,
  useTheme,
} from '@/constants/design';
import { BREAKER_LABELS, breakerColor } from '@/components/breaker-panel';
import { formatDuration, formatPercent } from '@/core/format';
import { cacheHitRate, formatCost } from '@/core/pricing';
import { ERROR_LABELS } from '@/core/taxonomy';
import type { Span } from '@/core/types';
import { INJECTOR_LABELS } from '@/core/chaos/engine';

import {
  Badge,
  CodeBlock,
  Collapsible,
  Divider,
  IconButton,
  KeyValue,
  Note,
} from './ui/primitives';

function stringify(value: unknown): string {
  if (value === undefined) return '—';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

interface ModelTurnView {
  text: string;
  thinking: string;
  toolCalls: { name: string; input: unknown }[];
}

/** Pulls the readable parts out of a model-call response, if it has them. */
function readModelTurn(span: Span): ModelTurnView | null {
  if (span.type !== 'llm_call') return null;
  const content = (span.response as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return null;

  const view: ModelTurnView = { text: '', thinking: '', toolCalls: [] };
  for (const raw of content) {
    const block = raw as { type?: string; text?: string; thinking?: string; name?: string; input?: unknown };
    if (block?.type === 'text' && typeof block.text === 'string') view.text += block.text;
    if (block?.type === 'thinking' && typeof block.thinking === 'string') {
      view.thinking += block.thinking;
    }
    if (block?.type === 'tool_use' && typeof block.name === 'string') {
      view.toolCalls.push({ name: block.name, input: block.input });
    }
  }
  return view.text || view.thinking || view.toolCalls.length ? view : null;
}

const BREAKER_EVENT_LABELS = {
  tripped: 'Breaker opened',
  blocked: 'Refused: breaker open',
  recovered: 'Breaker closed again',
} as const;

export function SpanDetailSheet({
  span,
  runStartedAt,
  onClose,
}: {
  span: Span | null;
  runStartedAt: number;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  if (!span) return null;

  const isOpen = span.endedAt === null;
  const endedAt = span.endedAt ?? span.startedAt;
  const color = spanColor(span.type, theme.scheme);
  const usage = span.usage;
  const turn = readModelTurn(span);
  const chaosLabel = span.chaosInjected
    ? ((INJECTOR_LABELS as Record<string, string>)[span.chaosInjected] ?? span.chaosInjected)
    : null;

  return (
    <Modal
      visible
      animationType="slide"
      transparent
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close span details"
        style={{ flex: 1, backgroundColor: theme.overlay }}
        onPress={onClose}
      />
      <View
        accessibilityViewIsModal
        style={{
          maxHeight: '86%',
          backgroundColor: theme.surface,
          borderTopLeftRadius: radius.lg + 4,
          borderTopRightRadius: radius.lg + 4,
          paddingTop: space.sm,
          // Keeps the last line clear of the home indicator / gesture bar.
          paddingBottom: Math.max(insets.bottom, space.lg),
        }}>
        <View
          style={{
            alignSelf: 'center',
            width: 36,
            height: 4,
            borderRadius: 2,
            backgroundColor: theme.borderStrong,
          }}
        />

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
            paddingLeft: space.lg,
            paddingRight: space.xs,
          }}>
          <View style={{ flex: 1, gap: 4, paddingVertical: space.sm }}>
            <Text
              accessibilityRole="header"
              style={[type.heading, { color: theme.text }]}
              numberOfLines={2}>
              {span.name}
            </Text>
            <View style={{ flexDirection: 'row', gap: space.xs, flexWrap: 'wrap' }}>
              <Badge label={SPAN_LABELS[span.type]} color={color} />
              {span.status === 'error' ? <Badge label="Failed" color={theme.danger} /> : null}
              {span.status === 'aborted' ? <Badge label="Cut short" color={theme.textFaint} /> : null}
              {chaosLabel ? <Badge label={`Chaos: ${chaosLabel}`} color={theme.danger} icon="flash" /> : null}
              {span.breaker?.event ? (
                <Badge
                  label={BREAKER_EVENT_LABELS[span.breaker.event]}
                  color={span.breaker.event === 'recovered' ? theme.success : theme.danger}
                  icon="git-branch-outline"
                />
              ) : null}
            </View>
          </View>
          <IconButton icon="close" label="Close span details" onPress={onClose} />
        </View>

        <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.lg }}>
          {span.error ? (
            <Note tone="danger" title={ERROR_LABELS[span.error.taxonomy]}>
              {span.error.message}
              {span.error.retryable
                ? '\n\nRetryable — this class of failure is retried with backoff.'
                : '\n\nNot retryable — retrying would fail the same way.'}
            </Note>
          ) : null}

          <View style={{ marginTop: space.sm }}>
            <KeyValue
              label="Status"
              value={isOpen ? 'running' : span.status}
              color={span.status === 'error' ? theme.danger : theme.text}
            />
            <KeyValue
              label="Duration"
              value={isOpen ? 'still running' : formatDuration(endedAt - span.startedAt)}
            />
            <KeyValue
              label="Started"
              value={`+${formatDuration(Math.max(0, span.startedAt - runStartedAt))} into the run`}
            />
            {span.attempt > 1 ? (
              <KeyValue label="Attempt" value={`#${span.attempt}`} color={theme.warning} />
            ) : null}
            {span.model ? <KeyValue label="Model" value={span.model} mono /> : null}
            {span.breaker ? (
              <KeyValue
                label="Breaker after"
                value={`${BREAKER_LABELS[span.breaker.state]} · ${span.breaker.failures} of 3 in a row`}
                color={breakerColor(span.breaker.state, theme)}
              />
            ) : null}
            {span.error ? (
              <KeyValue
                label="Failure class"
                value={ERROR_LABELS[span.error.taxonomy]}
                color={taxonomyColor(span.error.taxonomy, theme)}
              />
            ) : null}
          </View>

          {usage ? (
            <>
              <Divider />
              <KeyValue label="Input tokens" value={usage.inputTokens.toLocaleString()} />
              <KeyValue label="Output tokens" value={usage.outputTokens.toLocaleString()} />
              <KeyValue
                label="Cache read"
                value={usage.cacheReadInputTokens.toLocaleString()}
                color={usage.cacheReadInputTokens > 0 ? theme.success : theme.textMuted}
              />
              <KeyValue
                label="Cache write"
                value={usage.cacheCreationInputTokens.toLocaleString()}
              />
              <KeyValue label="Cache hit rate" value={formatPercent(cacheHitRate(usage))} />
              <KeyValue label="Cost" value={formatCost(span.costUsd ?? 0, span.unpriced)} />
            </>
          ) : null}

          {turn ? (
            <>
              <Divider />
              {turn.text ? (
                <View style={{ gap: space.xs }}>
                  <Text style={[type.overline, { color: theme.textMuted }]}>Model said</Text>
                  <Text selectable style={[type.body, { color: theme.text }]}>
                    {turn.text}
                  </Text>
                </View>
              ) : null}
              {turn.toolCalls.length > 0 ? (
                <View style={{ gap: space.xs, marginTop: turn.text ? space.md : 0 }}>
                  <Text style={[type.overline, { color: theme.textMuted }]}>Tools requested</Text>
                  {turn.toolCalls.map((call, index) => (
                    <Text
                      key={`${call.name}-${index}`}
                      selectable
                      style={[type.mono, { color: theme.text }]}>
                      {call.name}({JSON.stringify(call.input)})
                    </Text>
                  ))}
                </View>
              ) : null}
              {turn.thinking ? (
                <Collapsible title="Reasoning summary">
                  <Text selectable style={[type.caption, { color: theme.textMuted }]}>
                    {turn.thinking}
                  </Text>
                </Collapsible>
              ) : null}
            </>
          ) : null}

          <Divider />
          <CodeBlock label="Request">{stringify(span.request)}</CodeBlock>
          <View style={{ height: space.sm }} />
          <CodeBlock label="Response">{stringify(span.response)}</CodeBlock>
        </ScrollView>
      </View>
    </Modal>
  );
}
