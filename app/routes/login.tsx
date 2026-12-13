import { redirect, redirect as rrRedirect, type Cookie } from "react-router";
import type { Route } from "./+types/login";
import LoginComponent from "~/components/login/login-component";
import { createStripeSession, getStripeURL } from "~/.server/stripe.getters";
import { createGoogleSession, getGoogleURL } from "~/.server/google.getters";
import {
  commitSession,
  getRedirectCookie as redirectCookieFn,
} from "~/.server/sessions";
import { toDocumentPath } from "~/lib/safeNext";
import getBasicMetaTags from "~/utils/getBasicMetaTags";
import {
  sendConfirmation,
  sendMagicLink,
} from "~/.server/emails/sendAuthEmails";

export const loader = async ({ request, params }: Route.LoaderArgs) => {
  const setRedirectCookie = async (request: Request, next: string) => {
    const cookieHeader = request.headers.get("Cookie");
    const cookie = (await redirectCookieFn().parse(cookieHeader)) || {};
    cookie["next"] = next;
    return cookie as Cookie;
  };

  const getRedirectCookie = async (request: Request) => {
    const cookieHeader = request.headers.get("Cookie");
    return (await redirectCookieFn().parse(cookieHeader)) || {};
  };

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const auth = url.searchParams.get("auth");
  const next = url.searchParams.get("next") as string;
  const ref = url.searchParams.get("ref");

  let cookie = { next: "" } as any;
  // Arrancar el login con Google por GET (ligas desde otros sitios, p. ej. fancyfiles.app): un POST de
  // otro dominio lo rechaza la protección CSRF. Iniciar OAuth no cambia nada, así que GET es seguro.
  if (auth === "google" && !code && url.searchParams.get("start") === "1") {
    throw redirect(getGoogleURL());
  }
  if (next || ref) {
    // saving next and/or ref
    cookie = await setRedirectCookie(request, next || "");
    if (ref) cookie["ref"] = ref;
    if (!next && ref) {
      // Only ref param, no redirect needed — just set cookie and show login
      return new Response(null, {
        headers: {
          "Set-Cookie": await redirectCookieFn().serialize(cookie),
        },
      });
    }
    return new Response(null, {
      headers: {
        "Set-Cookie": await redirectCookieFn().serialize(cookie),
      },
    });
  }
  // the pair to handle multiple
  let session;

  // stripe returning with code (Stripe doesn't like param:auth=stripe)
  if (code && params.success === "success") {
    session = await createStripeSession(code, request);
  }

  if (code && auth === "google") {
    const redirectCookie = await getRedirectCookie(request);
    const refCode = redirectCookie["ref"] as string | undefined;
    session = await createGoogleSession(code, request, refCode);
    sendConfirmation(session.get("email")!);
    // Clear ref from cookie
    if (refCode) {
      redirectCookie["ref"] = undefined;
      // Cookie will be serialized below if there's a next redirect
    }
  }

  if (session) {
    cookie = await getRedirectCookie(request); // @todo revisit all this, maybe not needed
    if (cookie["next"]) {
      const next = toDocumentPath(cookie["next"]);
      cookie["next"] = undefined;
      throw redirect(next, {
        headers: {
          "set-cookie": await redirectCookieFn().serialize(cookie),
          "Set-Cookie": await commitSession(session),
        },
      });
    }
  }

  if (session) {
    throw redirect("/dash", {
      headers: {
        "Set-Cookie": await commitSession(session),
      },
    });
  }

  return redirect("/dash");
};

export const action = async ({ request }: Route.ClientActionArgs) => {
  const formData = await request.formData();
  const auth = formData.get("auth");
  switch (auth) {
    case "stripe":
      return rrRedirect(getStripeURL());
    case "google":
      return rrRedirect(getGoogleURL());
    case "email_signup": {
      const email = formData.get("email") as string;
      const displayName = formData.get("displayName") as string;
      const url = new URL(request.url);
      const next = url.searchParams.get("next");
      // ref viaja en el magic token JWT para que el referido funcione cross-device.
      const cookie =
        (await redirectCookieFn().parse(request.headers.get("Cookie"))) || {};
      const ref = url.searchParams.get("ref") || cookie["ref"];
      await sendMagicLink(email, { displayName, next, ref });
      return { state: "success" };
    }
    default:
      return { error: "Error" };
  }
};

export const meta = () =>
  getBasicMetaTags({
    title: "Creación de cuenta | EasyBits",
    description: "Elige tu plan y vende tu primer asset",
  });

export default function Login() {
  return <LoginComponent />;
}
