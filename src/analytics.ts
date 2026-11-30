const GA_MEASUREMENT_ID = 'G-0MPS5WH1C0';
const GTAG_SRC = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;

interface AnalyticsWindow extends Window {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
}

/**
 * Loads Google Analytics 4 from a same-origin module so strict CSP (`script-src`
 * without `'unsafe-inline'`) stays intact. Skipped during local development.
 */
export function initAnalytics(): void {
  if (!import.meta.env.PROD) {
    return;
  }
  const win = window as AnalyticsWindow;
  if (document.querySelector(`script[src="${GTAG_SRC}"]`)) {
    return;
  }

  const dataLayer = win.dataLayer ?? [];
  win.dataLayer = dataLayer;
  // GA4's gtag.js inspects Arguments objects in dataLayer, not plain arrays.
  function gtag(..._args: unknown[]): void {
    // oxlint-disable-next-line prefer-rest-params
    dataLayer.push(arguments);
  }
  win.gtag = gtag;
  gtag('js', new Date());
  gtag('config', GA_MEASUREMENT_ID);

  const script = document.createElement('script');
  script.async = true;
  script.src = GTAG_SRC;
  document.head.append(script);
}
