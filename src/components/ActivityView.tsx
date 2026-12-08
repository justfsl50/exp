import { useState } from 'react';
import { History, RotateCcw } from 'lucide-react';
import type { ActivityEntry } from '../../shared/types.ts';

interface ActivityViewProps {
  entries: ActivityEntry[];
  onRestoreDeleted: (activityId: string) => Promise<void>;
}

const ACTION_LABELS: Record<string, string> = {
  tx_created: 'Added',
  tx_updated: 'Edited',
  tx_deleted: 'Deleted',
  tx_restored: 'Restored',
  recurring_posted: 'Recurring',
  roommate_added: 'Roommate',
  roommate_archived: 'Archived',
  roommate_unarchived: 'Restored',
  user_joined: 'Account',
};

export function ActivityView({
  entries,
  onRestoreDeleted,
}: ActivityViewProps) {
  const [restoringId, setRestoringId] = useState('');
  const [error, setError] = useState('');

  async function handleRestore(id: string) {
    setError('');
    setRestoringId(id);
    try {
      await onRestoreDeleted(id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRestoringId('');
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && <div className="error-box">{error}</div>}

      <div className="card">
        <div className="card-header">
          <h3
            className="card-title"
            style={{ display: 'flex', alignItems: 'center', gap: 8 }}
          >
            <History size={16} /> Audit & Activity Log
          </h3>
          <span className="muted" style={{ fontSize: 12 }}>
            Latest {entries.length} events
          </span>
        </div>

        {entries.length === 0 ? (
          <div className="empty-state">No activity recorded yet.</div>
        ) : (
          <div className="list-rows">
            {entries.map((entry) => {
              const canRestore =
                entry.action === 'tx_deleted' &&
                entry.details &&
                !entry.details.restored;
              const pillClass =
                entry.action === 'tx_deleted'
                  ? 'pill-negative'
                  : entry.action === 'tx_updated'
                    ? 'pill-warning'
                    : entry.action === 'tx_restored' ||
                        entry.action === 'user_joined'
                      ? 'pill-positive'
                      : '';
              return (
                <div key={entry.id} className="list-row">
                  <div className="row-main">
                    <div style={{ minWidth: 0 }}>
                      <div className="row-title">
                        <span
                          className={`pill ${pillClass}`}
                          style={{ marginRight: 6 }}
                        >
                          {ACTION_LABELS[entry.action] ?? entry.action}
                        </span>
                        {entry.summary}
                      </div>
                      <div className="row-sub">
                        <span>{entry.actorName}</span>
                        <span>•</span>
                        <span>
                          {entry.createdAt.slice(0, 16).replace('T', ' ')} UTC
                        </span>
                      </div>
                    </div>
                  </div>
                  {canRestore && (
                    <div className="row-right">
                      <button
                        className="btn btn-sm"
                        disabled={restoringId === entry.id}
                        onClick={() => handleRestore(entry.id)}
                      >
                        <RotateCcw size={13} />{' '}
                        {restoringId === entry.id ? 'Restoring...' : 'Restore'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
