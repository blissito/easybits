import { data } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getUserOrRedirect } from "~/.server/getters";
import { createPackCheckout } from "~/.server/stripe";
import { GENERATION_PACKS, WEB_PACKS, getUserPlan } from "~/lib/plans";

export async function loader({ request }: LoaderFunctionArgs) {
  const user = await getUserOrRedirect(request);
  const plan = getUserPlan(user);

  const packs = GENERATION_PACKS.map((pack) => ({
    id: pack.id,
    generations: pack.generations,
    price: pack.prices[plan],
  }));

  return data({ packs, plan, webPacks: WEB_PACKS });
}

export async function action({ request }: ActionFunctionArgs) {
  const user = await getUserOrRedirect(request);
  const plan = getUserPlan(user);

  const body = await request.json();
  const { packId, packType = "credits", autoTopup = false } = body;

  // Look up in the right pack array
  if (packType === "web") {
    const pack = WEB_PACKS.find((p) => p.id === packId);
    if (!pack) {
      return data({ error: "Pack web no encontrado" }, { status: 400 });
    }
    const url = await createPackCheckout({
      userId: user.id,
      email: user.email,
      packId: pack.id,
      queries: pack.queries,
      priceMxn: pack.price,
      type: "web_pack",
    });
    return data({ url });
  }

  if (packType === "tokens") {
    // Paquetes de tokens retirados el 14-dic-2026 (fin de la reventa de tokens).
    return data({ error: "Los paquetes de tokens de IA ya no están a la venta." }, { status: 410 });
  }
  // Default: credit packs (backward compatible)
  const pack = GENERATION_PACKS.find((p) => p.id === packId);
  if (!pack) {
    return data({ error: "Pack no encontrado" }, { status: 400 });
  }

  const url = await createPackCheckout({
    userId: user.id,
    email: user.email,
    packId: pack.id,
    generations: pack.generations,
    priceMxn: pack.promoPrice ?? pack.prices[plan],
    autoTopup: !!autoTopup,
  });

  return data({ url });
}
