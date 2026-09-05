/**
 * Span detail sheet (PRD FR-2.2).
 *
 * Shows the raw request and response, not a prettified summary. When an agent
 * misbehaves, the question is always "what exactly did we send and what exactly
 * came back" — and any layer of interpretation between the reader and those two
 * blobs is a layer that can hide the bug.
 */

import { Modal, Pressable, ScrollView, Text, View } from 'react-native';

import {
  SPAN_LABELS,
  radius,
  space,
  spanColor,
  taxonomyColor,
  type,
  useTheme,
} from '@/constants/design';
import { ERROR_LABELS } from '@/core/taxonomy';
import { cacheHitRate, formatUsd } from '@/core/pricing';
import type { Span } from '@/core/types';

import { Badge, CodeBlock, Divider, KeyValue } from './ui/primitives';
import { formatDuration } from './span-timeline';

function stringify(value: unknown): string {
  if (value === undefined) return '—';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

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
  if (!span) return null;

  const endedAt = span.endedAt ?? span.startedAt;
  const color = spanColor(span.type, theme.scheme);
  const usage = span.usage;

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: theme.overlay }} onPress={onClose} />
      <View
        style={{
          maxHeight: '82%',
          backgroundColor: theme.surface,
          borderTopLeftRadius: radius.lg,
          borderTopRightRadius: radius.lg,
          padding: space.lg,
          paddingBottom: space.xxl,
        }}>
        <View
          style={{
            alignSelf: 'center',
            width: 36,
            height: 4,
            borderRadius: 2,
            backgroundColor: theme.borderStrong,
            marginBottom: space.md,
          }}
        />

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: space.sm,
          }}>
          <Text style={[type.heading, { color: theme.text, flexShrink: 1 }]} numberOfLines={1}>
            {span.name}
          </Text>
          <Badge label={SPAN_LABELS[span.type]} color={color} />
        </View>

        <ScrollView style={{ marginTop: space.md }} contentContainerStyle={{ paddingBottom: space.xl }}>
          <KeyValue
            label="Status"
            value={span.status}
            color={span.status === 'error' ? theme.danger : theme.text}
          />
          <KeyValue label="Duration" value={formatDuration(endedAt - span.startedAt)} />
          <KeyValue
            label="Offset from run start"
            value={formatDuration(span.startedAt - runStartedAt)}
          />
          {span.attempt > 1 ? (
            <KeyValue label="Attempt" value={`#${span.attempt}`} color={theme.warning} />
          ) : null}
          {span.model ? <KeyValue label="Model" value={span.model} mono /> : null}
          {span.chaosInjected ? (
            <KeyValue label="Chaos injected" value={span.chaosInjected} color={theme.danger} />
          ) : null}

          {span.error ? (
            <>
              <Divider />
              <KeyValue
                label="Failure class"
                value={ERROR_LABELS[span.error.taxonomy]}
                color={taxonomyColor(span.error.taxonomy, theme)}
              />
              <KeyValue
                label="Retryable"
                value={span.error.retryable ? 'yes' : 'no'}
                color={span.error.retryable ? theme.warning : theme.textMuted}
              />
              <Text style={[type.caption, { color: theme.danger, marginTop: space.xs }]}>
                {span.error.message}
              </Text>
            </>
          ) : null}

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
              <KeyValue label="Cache hit rate" value={`${Math.round(cacheHitRate(usage) * 100)}%`} />
              <KeyValue
                label="Cost"
                value={formatUsd(span.costUsd ?? 0)}
                color={theme.text}
              />
            </>
          ) : null}

          <Divider />
          <Text style={[type.label, { color: theme.textMuted }]}>Request</Text>
          <CodeBlock>{stringify(span.request)}</CodeBlock>

          <Text style={[type.label, { color: theme.textMuted, marginTop: space.md }]}>
            Response
          </Text>
          <CodeBlock>{stringify(span.response)}</CodeBlock>
        </ScrollView>
      </View>
    </Modal>
  );
}
