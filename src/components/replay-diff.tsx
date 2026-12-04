/**
 * Side-by-side replay diff (PRD FR-2.6).
 *
 * The original run on the left, the replay on the right, one row per step,
 * aligned so a step both runs took sits on one line. The summary above says
 * whether anything moved; the rows say exactly where.
 */

import { Pressable, Text, View } from 'react-native';

import { Button, Card, Divider, KeyValue, Note, SectionHeader } from '@/components/ui/primitives';
import {
  STATUS_LABELS,
  radius,
  space,
  spanColor,
  tint,
  type,
  useTheme,
  type Theme,
} from '@/constants/design';
import { formatDuration, formatUsdDelta, plural } from '@/core/format';
import { formatCost, formatUsd } from '@/core/pricing';
import { diffRuns, type DiffKind, type DiffRow, type DiffStep } from '@/core/replay-diff';
import type { Run, Span } from '@/core/types';

const KIND_LABELS: Record<DiffKind, string> = {
  same: 'same',
  changed: 'changed',
  removed: 'only in the original',
  added: 'only in the replay',
};

function kindColor(kind: DiffKind, theme: Theme): string | null {
  if (kind === 'changed') return theme.warning;
  if (kind === 'removed') return theme.danger;
  if (kind === 'added') return theme.success;
  return null;
}

export function ReplayDiff({
  original,
  replay,
  title = 'Replay diff',
  openLabel,
  onOpen,
  onSelectSpan,
}: {
  original: Run;
  replay: Run;
  title?: string;
  /** Label of the header button, e.g. "Open replay" or "Open original". */
  openLabel: string;
  onOpen: () => void;
  /** Opens a step's raw request/response; `run` is the side it came from. */
  onSelectSpan: (span: Span, run: Run) => void;
}) {
  const theme = useTheme();
  const diff = diffRuns(original, replay);
  const sameStatus = original.status === replay.status;
  const costDelta = replay.totalCostUsd - original.totalCostUsd;
  const moved = diff.counts.changed + diff.counts.removed + diff.counts.added;

  return (
    <>
      <SectionHeader
        caption={diff.identical ? 'same route' : `${plural(moved, 'step')} ${moved === 1 ? 'differs' : 'differ'}`}
        action={<Button label={openLabel} variant="ghost" size="sm" icon="open-outline" onPress={onOpen} />}>
        {title}
      </SectionHeader>

      <Card style={{ paddingVertical: space.sm }}>
        <KeyValue
          label="Status"
          value={
            sameStatus
              ? `${STATUS_LABELS[replay.status]} (unchanged)`
              : `${STATUS_LABELS[original.status]} → ${STATUS_LABELS[replay.status]}`
          }
          color={sameStatus ? theme.text : theme.warning}
        />
        <KeyValue
          label="Route"
          value={diff.identical ? 'unchanged' : 'changed'}
          color={diff.identical ? theme.success : theme.danger}
        />
        <KeyValue
          label="Answer"
          value={diff.sameOutput ? 'same text' : 'different text'}
          color={diff.sameOutput ? theme.text : theme.warning}
        />
        <KeyValue label="Turns" value={`${original.iterations} → ${replay.iterations}`} />
        <KeyValue
          label="Duration"
          value={`${formatDuration(original.durationMs)} → ${formatDuration(replay.durationMs)}`}
        />
        <KeyValue
          label="Cost"
          // A difference between costs that leave out unpriced calls means nothing.
          value={
            original.unpriced || replay.unpriced
              ? formatCost(replay.totalCostUsd, true)
              : `${formatUsd(replay.totalCostUsd)} (${formatUsdDelta(costDelta)})`
          }
          color={costDelta > 0.00005 ? theme.warning : theme.text}
        />
      </Card>

      <Card style={{ marginTop: space.sm, paddingHorizontal: space.sm, paddingVertical: space.sm }}>
        <View style={{ flexDirection: 'row', paddingBottom: space.xs }}>
          <Text style={[type.overline, { color: theme.textMuted, flex: 1, paddingLeft: space.xs }]}>
            Original
          </Text>
          <View style={{ width: GUTTER }} />
          <Text style={[type.overline, { color: theme.textMuted, flex: 1, paddingLeft: space.xs }]}>
            Replay
          </Text>
        </View>
        <Divider spacing={space.xs} />
        {diff.rows.map((row, index) => (
          <DiffRowView
            key={`${row.left?.span.id ?? '-'}:${row.right?.span.id ?? '-'}:${index}`}
            row={row}
            onSelect={(span, side) => onSelectSpan(span, side === 'left' ? original : replay)}
          />
        ))}
      </Card>

      {!diff.identical ? (
        <Note tone="warn">
          The agent took a different route for the same input. That is the non-determinism the
          eval suite measures across repetitions. Tap a step for its raw request and response.
        </Note>
      ) : (
        <Text style={[type.caption, { color: theme.textFaint, marginTop: space.sm }]}>
          Every step lines up. Timings differ run to run and are not counted as changes.
        </Text>
      )}
    </>
  );
}

const GUTTER = 14;

function DiffRowView({
  row,
  onSelect,
}: {
  row: DiffRow;
  onSelect: (span: Span, side: 'left' | 'right') => void;
}) {
  const theme = useTheme();
  const accent = kindColor(row.kind, theme);
  // Read out on each cell: a grouped row would hide the tappable cells.
  const note = [KIND_LABELS[row.kind], ...row.changes].join(', ');

  return (
    <View
      style={{
        paddingVertical: 2,
        borderRadius: radius.sm,
        backgroundColor: accent ? tint(accent, 0.08) : 'transparent',
      }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <StepCell side="Original" note={note} step={row.left} onPress={(span) => onSelect(span, 'left')} />
        <View style={{ width: GUTTER, alignItems: 'center' }}>
          {accent ? (
            <Text style={[type.label, { color: accent }]}>
              {row.kind === 'added' ? '+' : row.kind === 'removed' ? '−' : '≠'}
            </Text>
          ) : null}
        </View>
        <StepCell side="Replay" note={note} step={row.right} onPress={(span) => onSelect(span, 'right')} />
      </View>
      {row.changes.length ? (
        <Text
          style={[
            type.caption,
            { color: theme.warning, paddingHorizontal: space.xs, paddingBottom: 2 },
          ]}>
          {row.changes.join(' · ')}
        </Text>
      ) : null}
    </View>
  );
}

function StepCell({
  side,
  note,
  step,
  onPress,
}: {
  side: string;
  note: string;
  step?: DiffStep;
  onPress: (span: Span) => void;
}) {
  const theme = useTheme();
  if (!step) {
    return (
      <View
        accessible
        accessibilityLabel={`${side}: no step here, ${note}`}
        style={{ flex: 1, minHeight: 32, justifyContent: 'center', paddingLeft: space.xs }}>
        <Text style={[type.caption, { color: theme.textFaint }]}>—</Text>
      </View>
    );
  }
  const failed = step.span.status === 'error';
  return (
    <Pressable
      onPress={() => onPress(step.span)}
      accessibilityRole="button"
      accessibilityLabel={`${side}: ${step.label}, ${step.span.status}, ${note}`}
      accessibilityHint="Opens the raw request and response"
      style={({ pressed }) => ({
        flex: 1,
        minHeight: 32,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: space.xs + step.depth * 10,
        paddingRight: space.xs,
        borderRadius: radius.sm,
        backgroundColor: pressed ? theme.surfaceAlt : 'transparent',
      })}>
      <View
        style={{ width: 3, height: 14, borderRadius: 2, backgroundColor: spanColor(step.span.type, theme.scheme) }}
      />
      <Text
        numberOfLines={1}
        style={[type.caption, { color: failed ? theme.danger : theme.text, flexShrink: 1 }]}>
        {step.label}
      </Text>
      {failed ? <Text style={[type.caption, { color: theme.danger }]}>✕</Text> : null}
    </Pressable>
  );
}
