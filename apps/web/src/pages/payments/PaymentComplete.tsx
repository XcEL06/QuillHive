import { useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { AppLayout } from '@/components/layout/AppLayout';
import { Button } from '@/components/ui/button';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { getStoredToken, apiFetch } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { BackButton } from '@/components/ui/BackButton';

export default function PaymentComplete() {
  const t = useT();
  const search = useSearch();
  const [state, setState] = useState<'loading' | 'success' | 'error'>('loading');
  const [message, setMessage] = useState('Confirming your payment...');

  useEffect(() => {
    const params = new URLSearchParams(search);
    // Flutterwave returns transaction_id + tx_ref; Stripe returns
    // stripe_session_id + tx_ref (and payment_cancelled=1 on cancel).
    const transactionId = params.get('transaction_id');
    const stripeSessionId = params.get('stripe_session_id');
    const txRef = params.get('tx_ref');
    if (params.get('payment_cancelled')) {
      setState('error');
      setMessage(t("ui.paymentCancelledYouWereNotCharged", "Payment cancelled, you were not charged. You can buy the service again from Workspace whenever you are ready."));
      return;
    }
    if (!txRef || (!transactionId && !stripeSessionId)) {
      setState('error');
      setMessage(t("ui.thePaymentReferenceIsMissingIf", "The payment reference is missing. If you were charged, contact support with your receipt."));
      return;
    }
    const verifyQuery = stripeSessionId
      ? `stripeSessionId=${encodeURIComponent(stripeSessionId)}&txRef=${encodeURIComponent(txRef)}`
      : `transactionId=${encodeURIComponent(transactionId!)}&txRef=${encodeURIComponent(txRef)}`;

    apiFetch(`/api/payments/service/verify?${verifyQuery}`, {
      headers: getStoredToken() ? { Authorization: `Bearer ${getStoredToken()}` } : {},
    })
      .then(async response => {
        const data = await response.json() as { error?: string; status?: string };
        if (!response.ok) throw new Error(data.error ?? 'Payment verification failed');
        setState('success');
        setMessage(data.status === 'refund_owed'
          ? 'This purchase was already paid, so this duplicate payment is recorded as a refund owed to you. Contact support if it is not settled.'
          : "Payment confirmed. The creator can begin your service. You paid QuillHive through the payment gateway. The creator's earnings stay pending in QuillHive's ledger (not third-party escrow) and become available when you complete the work in Workspace.");
      })
      .catch(error => {
        setState('error');
        setMessage(error instanceof Error ? error.message : 'Payment verification failed.');
      });
  }, [search]);

  return (
    <AppLayout>
      <div className="max-w-lg mx-auto py-8">
        <BackButton fallback="/workspace?tab=services" />
        <div className="pt-8 text-center space-y-5">
        {state === 'loading' && <Loader2 className="w-12 h-12 mx-auto text-primary animate-spin" />}
        {state === 'success' && <CheckCircle2 className="w-12 h-12 mx-auto text-emerald-500" />}
        {state === 'error' && <XCircle className="w-12 h-12 mx-auto text-destructive" />}
        <h1 className="text-2xl font-bold">{state === 'success' ? t('payment.complete', 'Payment complete') : state === 'error' ? t('payment.attention', 'Payment needs attention') : t('payment.confirming', 'Confirming payment')}</h1>
        <p className="text-sm text-muted-foreground">{message}</p>
        {state !== 'loading' && <Button asChild className="rounded-xl"><Link href="/workspace?tab=services">{t('payment.returnWorkspace', 'Return to Workspace')}</Link></Button>}
        </div>
      </div>
    </AppLayout>
  );
}