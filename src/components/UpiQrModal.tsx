import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, QrCode, X } from 'lucide-react';
import {
  buildUpiUri,
  formatMoney,
  inferCurrencyCode,
} from '../../shared/finance.ts';
import type { Roommate } from '../../shared/types.ts';

interface UpiQrModalProps {
  from: Roommate;
  to: Roommate;
  amountCents: number;
  currency: string;
  householdName: string;
  onClose: () => void;
  onMarkSettled: () => void;
}

export function UpiQrModal({
  from,
  to,
  amountCents,
  currency,
  householdName,
  onClose,
  onMarkSettled,
}: UpiQrModalProps) {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copied, setCopied] = useState(false);

  const upiUri = buildUpiUri({
    upiId: to.upiId ?? '',
    payeeName: to.name,
    amountCents,
    note: `${householdName} settle`,
    currencyCode: inferCurrencyCode(currency),
  });

  useEffect(() => {
    QRCode.toDataURL(upiUri, { width: 220, margin: 1 })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [upiUri]);

  async function copyUpiId() {
    if (!to.upiId) return;
    try {
      await navigator.clipboard.writeText(to.upiId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt('UPI ID:', to.upiId);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        style={{ maxWidth: 380 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <QrCode size={17} /> Pay {to.name}
          </h2>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div style={{ textAlign: 'center' }}>
          <div className="muted" style={{ fontSize: 12.5 }}>
            {from.name} → {to.name}
          </div>
          <div
            className="tabular"
            style={{ fontSize: 26, fontWeight: 700, margin: '4px 0 12px' }}
          >
            {formatMoney(amountCents, currency)}
          </div>
          {qrDataUrl && (
            <img
              src={qrDataUrl}
              alt={`UPI QR for ${to.name}`}
              style={{
                width: 210,
                height: 210,
                borderRadius: 12,
                background: '#fff',
                padding: 8,
                border: '1px solid var(--border-hairline)',
              }}
            />
          )}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              marginTop: 10,
              fontSize: 12.5,
            }}
          >
            <span className="muted">{to.upiId}</span>
            <button className="btn btn-ghost btn-sm" onClick={copyUpiId}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <a className="btn btn-sm" href={upiUri}>
            <ExternalLink size={14} /> Open UPI App
          </a>
          <button
            className="btn btn-primary btn-sm"
            onClick={() => {
              onClose();
              onMarkSettled();
            }}
          >
            <Check size={14} /> Mark Settled
          </button>
        </div>
      </div>
    </div>
  );
}
