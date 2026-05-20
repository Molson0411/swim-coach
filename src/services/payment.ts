import { auth } from "../firebase";

const LOCAL_API_BASE_URL = "http://localhost:3001";
const CONFIGURED_API_BASE_URL = normalizeApiBaseUrl(import.meta.env.VITE_API_BASE_URL);

type EcpayCheckoutResponse = {
  checkoutUrl: string;
  params: Record<string, string | number>;
};

const ECPAY_STAGE_CHECKOUT_URL = "https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5";

export async function startEcpayCheckout(uid: string) {
  const token = await auth.currentUser?.getIdToken();
  if (!token) {
    throw new Error("請先登入 Google 帳戶。");
  }

  const apiBaseUrl = resolvePaymentApiBaseUrl();
  const response = await fetch(`${apiBaseUrl}/api/payment/checkout`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ uid }),
  });

  const result = await response.json().catch(() => null) as EcpayCheckoutResponse | { message?: string; error?: string } | null;
  if (!response.ok || !isEcpayCheckoutResponse(result)) {
    const errorResult = result && !isEcpayCheckoutResponse(result) ? result : null;
    throw new Error(errorResult?.message || errorResult?.error || "建立綠界訂單失敗。");
  }

  submitEcpayForm(result.checkoutUrl || ECPAY_STAGE_CHECKOUT_URL, result.params);
}

function resolvePaymentApiBaseUrl() {
  const isLocalPage = isLocalBrowserHost();

  if (CONFIGURED_API_BASE_URL && (isLocalPage || !isLocalApiUrl(CONFIGURED_API_BASE_URL))) {
    return CONFIGURED_API_BASE_URL;
  }

  if (isLocalPage) {
    return LOCAL_API_BASE_URL;
  }

  throw new Error("正式環境尚未設定 VITE_API_BASE_URL，無法建立綠界結帳訂單。");
}

function normalizeApiBaseUrl(value: string | undefined) {
  return (value || "").trim().replace(/\/$/, "");
}

function isLocalBrowserHost() {
  return ["localhost", "127.0.0.1"].includes(window.location.hostname);
}

function isLocalApiUrl(value: string) {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(value);
}

function isEcpayCheckoutResponse(value: unknown): value is EcpayCheckoutResponse {
  return Boolean(
    value
    && typeof value === "object"
    && "checkoutUrl" in value
    && "params" in value
  );
}

function submitEcpayForm(checkoutUrl: string, params: Record<string, string | number>) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = checkoutUrl;
  form.style.display = "none";

  Object.entries(params).forEach(([name, value]) => {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = String(value);
    form.appendChild(input);
  });

  document.body.appendChild(form);
  form.submit();
}
