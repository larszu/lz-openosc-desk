// Thermocouple types the meter doesn't convert (it does type K only, upstream #183): DC mV plus the cold
// junction's EMF, inverted through the NIST ITS-90 reference function like the firmware's TypeK.

export const TC_TYPES = ['K', 'B', 'E', 'J', 'N', 'R', 'S', 'T'] as const;
export type TcType = Exclude<(typeof TC_TYPES)[number], 'K'>;

// The cold junction a type converts with on the meter (0.22.12, SCPI_DESKTOP.md: K any, B 0–100 °C, others
// −40–100 °C); outside it the meter gives no temperature. null: any.
export const junctionWindow = (t: 'K' | TcType): [number, number] | null => (t === 'K' ? null : t === 'B' ? [0, 100] : [-40, 100]);
// A SYST:DMM:TEMP:TYPE? reply as the store keeps it: null for K, undefined for anything unknown.
export function tcOf(reply: string | undefined): TcType | null | undefined {
  const t = reply?.trim().toUpperCase();
  if (t === 'K') return null;
  return TC_TYPES.find((x): x is TcType => x === t && x !== 'K');
}

// NIST SRD 60 (public domain): EMF in mV against a 0 °C junction, per segment [from °C, to °C, c0, c1, …].
const NIST: Record<TcType, number[][]> = {
  B: [
    [0, 630.615, 0, -0.00024650818346, 5.9040421171e-06, -1.3257931636e-09, 1.5668291901e-12, -1.694452924e-15, 6.2990347094e-19],
    [630.615, 1820.0, -3.8938168621, 0.02857174747, -8.4885104785e-05, 1.5785280164e-07, -1.6835344864e-10, 1.1109794013e-13, -4.4515431033e-17, 9.8975640821e-21, -9.3791330289e-25],
  ],
  E: [
    [-270.0, 0, 0, 0.058665508708, 4.5410977124e-05, -7.7998048686e-07, -2.5800160843e-08, -5.9452583057e-10, -9.3214058667e-12, -1.0287605534e-13, -8.0370123621e-16, -4.3979497391e-18, -1.6414776355e-20, -3.9673619516e-23, -5.5827328721e-26, -3.4657842013e-29],
    [0, 1000.0, 0, 0.05866550871, 4.5032275582e-05, 2.8908407212e-08, -3.3056896652e-10, 6.502440327e-13, -1.9197495504e-16, -1.2536600497e-18, 2.1489217569e-21, -1.4388041782e-24, 3.5960899481e-28],
  ],
  J: [
    [-210.0, 760.0, 0, 0.050381187815, 3.047583693e-05, -8.568106572e-08, 1.3228195295e-10, -1.7052958337e-13, 2.0948090697e-16, -1.2538395336e-19, 1.5631725697e-23],
    [760.0, 1200.0, 296.45625681, -1.4976127786, 0.0031787103924, -3.1847686701e-06, 1.5720819004e-09, -3.0691369056e-13],
  ],
  N: [
    [-270.0, 0, 0, 0.026159105962, 1.0957484228e-05, -9.3841111554e-08, -4.6412039759e-11, -2.6303357716e-12, -2.2653438003e-14, -7.6089300791e-17, -9.3419667835e-20],
    [0, 1300.0, 0, 0.025929394601, 1.571014188e-05, 4.3825627237e-08, -2.5261169794e-10, 6.4311819339e-13, -1.0063471519e-15, 9.9745338992e-19, -6.0863245607e-22, 2.0849229339e-25, -3.0682196151e-29],
  ],
  R: [
    [-50.0, 1064.18, 0, 0.00528961729765, 1.39166589782e-05, -2.38855693017e-08, 3.56916001063e-11, -4.62347666298e-14, 5.00777441034e-17, -3.73105886191e-20, 1.57716482367e-23, -2.81038625251e-27],
    [1064.18, 1664.5, 2.95157925316, -0.00252061251332, 1.59564501865e-05, -7.64085947576e-09, 2.05305291024e-12, -2.93359668173e-16],
    [1664.5, 1768.1, 152.232118209, -0.268819888545, 0.000171280280471, -3.45895706453e-08, -9.34633971046e-15],
  ],
  S: [
    [-50.0, 1064.18, 0, 0.00540313308631, 1.2593428974e-05, -2.32477968689e-08, 3.22028823036e-11, -3.31465196389e-14, 2.55744251786e-17, -1.25068871393e-20, 2.71443176145e-24],
    [1064.18, 1664.5, 1.32900444085, 0.00334509311344, 6.54805192818e-06, -1.64856259209e-09, 1.29989605174e-14],
    [1664.5, 1768.1, 146.628232636, -0.258430516752, 0.000163693574641, -3.30439046987e-08, -9.43223690612e-15],
  ],
  T: [
    [-270.0, 0, 0, 0.038748106364, 4.4194434347e-05, 1.1844323105e-07, 2.0032973554e-08, 9.0138019559e-10, 2.2651156593e-11, 3.6071154205e-13, 3.8493939883e-15, 2.8213521925e-17, 1.4251594779e-19, 4.8768662286e-22, 1.079553927e-24, 1.3945027062e-27, 7.9795153927e-31],
    [0, 400.0, 0, 0.038748106364, 3.329222788e-05, 2.0618243404e-07, -2.1882256846e-09, 1.0996880928e-11, -3.0815758772e-14, 4.547913529e-17, -2.7512901673e-20],
  ],
};

// Type B is flat near 0 °C (non-monotonic below ~42 °C) and NIST's own inverse starts at 250 °C.
const FROM: Partial<Record<TcType, number>> = { B: 250 };

export function tcEmf(type: TcType, celsius: number): number {
  const segs = NIST[type];
  const [, , ...c] = segs.find((s) => celsius <= s[1]) ?? segs.at(-1)!;
  let mv = 0;
  for (let i = c.length - 1; i >= 0; i--) mv = mv * celsius + c[i];
  return mv;
}

// The span a type converts over, °C.
export const tcRange = (type: TcType): [number, number] => [FROM[type] ?? NIST[type][0][0], NIST[type].at(-1)![1]];

// °C of a thermocouple whose terminals read `volts` with the cold junction at `junctionC`; null outside the
// type's range. Bisection: the reference functions are monotonic over [from, to].
export function tcCelsius(type: TcType, volts: number, junctionC: number): number | null {
  const mv = volts * 1000 + tcEmf(type, junctionC);
  let [lo, hi] = tcRange(type);
  if (!(mv >= tcEmf(type, lo) && mv <= tcEmf(type, hi))) return null;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (tcEmf(type, mid) < mv) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
