// Cobro de FancyFiles con Stripe (cuenta de fixtergeek, que comparten varias apps). SDK oficial con el cliente
// `fetch` y la verificación de firma con WebCrypto: el patrón que documenta Stripe para Cloudflare Workers.
//
// ⚠️ La metadata es SÓLO `{ app: "fancyfiles", u }`: el webhook de fixtergeek trata como compra suya sin cumplir
// cualquier pago con `type`, y el de EasyBits todo lo que traiga `plan`. Sin esas llaves, los dos lo ignoran.
import Stripe from "stripe";

export const APP = "fancyfiles";
export const FREE_DOCS = 3;
export const PRICE_MXN = 99;

export interface BillingEnv {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
}

export interface Plan {
  email: string | null;
  customerId: string | null;
  subId: string | null;
  status: string | null;
  /** Fin del periodo pagado (ms). */
  periodEnd: number | null;
  docs: number;
}

/** Pro: suscripción activa (o en prueba); con el cobro fallando, hasta que se acabe lo ya pagado. */
export function isPro(p: Pick<Plan, "status" | "periodEnd">, now = Date.now()): boolean {
  if (p.status === "active" || p.status === "trialing") return true;
  return p.status === "past_due" && !!p.periodEnd && p.periodEnd > now;
}

/** Puede crear otro documento: Pro, o le quedan de los gratis. */
export const canCreate = (p: Plan) => isPro(p) || p.docs < FREE_DOCS;

const stripe = (env: BillingEnv) => {
  if (!env.STRIPE_SECRET_KEY) throw new Error("Stripe no está configurado");
  return new Stripe(env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient(), apiVersion: "2023-10-16" as any });
};

export async function checkoutUrl(env: BillingEnv, origin: string, u: string, plan: Plan): Promise<string> {
  const meta = { app: APP, u };
  const s = await stripe(env).checkout.sessions.create({
    mode: "subscription",
    line_items: [
      {
        quantity: 1,
        price_data: { currency: "mxn", unit_amount: PRICE_MXN * 100, recurring: { interval: "month" }, product_data: { name: "FancyFiles Pro" } },
      },
    ],
    ...(plan.customerId ? { customer: plan.customerId } : plan.email ? { customer_email: plan.email } : {}),
    client_reference_id: u,
    metadata: meta,
    subscription_data: { metadata: meta },
    allow_promotion_codes: true,
    locale: "es-419",
    success_url: `${origin}/docs?pro=1`,
    cancel_url: `${origin}/plan`,
  });
  if (!s.url) throw new Error("Stripe no regresó la liga de pago");
  return s.url;
}

export async function portalUrl(env: BillingEnv, origin: string, customerId: string): Promise<string> {
  const s = await stripe(env).billingPortal.sessions.create({ customer: customerId, return_url: `${origin}/plan`, locale: "es-419" as any });
  return s.url;
}

/** Lo que el webhook cambia en el plan de un usuario (`u`), o null si el evento no es de FancyFiles. */
export type PlanUpdate = { u: string; set: Partial<Pick<Plan, "customerId" | "subId" | "status" | "periodEnd">> };

export function planUpdateFromEvent(event: { type: string; data: { object: any } }): PlanUpdate | null {
  const o = event.data.object;
  if (o?.metadata?.app !== APP || !o.metadata.u) return null;
  const u = String(o.metadata.u);
  const id = (x: unknown) => (typeof x === "string" ? x : (x as { id?: string } | null)?.id);
  if (event.type === "checkout.session.completed") {
    if (o.mode !== "subscription") return null;
    return { u, set: { customerId: id(o.customer), subId: id(o.subscription), ...(o.payment_status === "paid" ? { status: "active" } : {}) } };
  }
  if (event.type.startsWith("customer.subscription.")) {
    // Con API ≥ 2025-03 el periodo vive en cada item y no en la raíz.
    const end = o.current_period_end ?? o.items?.data?.[0]?.current_period_end;
    return { u, set: { customerId: id(o.customer), subId: o.id, status: event.type.endsWith(".deleted") ? "canceled" : o.status, periodEnd: end ? end * 1000 : null } };
  }
  return null;
}

/** Verifica la firma de Stripe y regresa el evento (o null si no es válida). */
export async function verifyEvent(env: BillingEnv, req: Request): Promise<{ type: string; data: { object: any } } | null> {
  if (!env.STRIPE_WEBHOOK_SECRET || !env.STRIPE_SECRET_KEY) return null;
  const body = await req.text();
  try {
    return (await stripe(env).webhooks.constructEventAsync(body, req.headers.get("stripe-signature") || "", env.STRIPE_WEBHOOK_SECRET, undefined, Stripe.createSubtleCryptoProvider())) as any;
  } catch {
    return null;
  }
}
