# Fair comparison (results/fair)

Medians across repeats, (min–max) in brackets. Ratios are geometric means of per-repeat ratios with a 95% bootstrap interval in square brackets.
3,394,314 measured requests in total, 0 failed.

## Same fixed load, local dependencies (500 small / 40 large / 16 batch req/s)

| | Node | Bun | Go | Rust |
|---|---:|---:|---:|---:|
| small: CPU ms/req | 1.193 (1.018–1.244) | 0.578 (0.499–0.701) | 0.808 (0.590–0.838) | 0.592 (0.558–0.670) |
| small: CPU used | 0.58 (0.50–0.60) | 0.28 (0.24–0.34) | 0.39 (0.29–0.40) | 0.29 (0.27–0.32) |
| small: p50 ms | 4.5 (2.1–10.0) | 2.4 (1.6–8.0) | 3.8 (1.4–9.1) | 2.5 (2.1–8.6) |
| small: p99 ms | 54.1 (42.2–109.6) | 12.1 (10.1–63.0) | 17.6 (8.4–80.2) | 13.2 (10.8–72.3) |
| small: typical RSS MB | 163 (162–168) | 55 (53–58) | 71 (70–74) | 40 (39–41) |
| small: peak RSS MB | 167 (164–186) | 61 (58–63) | 75 (74–89) | 40 (39–41) |
| small: container peak MB | 119 (116–139) | 25 (24–29) | 68 (66–82) | 39 (38–39) |
| small: failed | 0 | 0 | 0 | 0 |
| large: CPU ms/req | 10.634 (10.036–11.582) | 7.082 (6.370–7.414) | 6.450 (5.970–6.966) | 5.026 (4.385–5.340) |
| large: CPU used | 0.42 (0.39–0.46) | 0.28 (0.25–0.29) | 0.25 (0.23–0.27) | 0.20 (0.17–0.21) |
| large: p50 ms | 12.9 (10.7–15.7) | 12.4 (10.0–14.4) | 11.2 (9.4–13.6) | 10.5 (8.0–12.2) |
| large: p99 ms | 45.1 (36.3–60.3) | 27.2 (17.2–54.5) | 24.2 (18.8–43.1) | 21.5 (14.2–37.0) |
| large: typical RSS MB | 189 (188–214) | 97 (94–100) | 23 (23–24) | 12 (10–12) |
| large: peak RSS MB | 202 (197–225) | 110 (105–113) | 27 (26–28) | 15 (13–16) |
| large: container peak MB | 150 (145–173) | 72 (68–74) | 16 (15–17) | 9 (8–10) |
| large: failed | 0 | 0 | 0 | 0 |
| batch: CPU ms/req | 23.689 (20.347–26.015) | 7.582 (6.563–8.321) | 12.856 (12.113–14.348) | 7.477 (6.407–8.582) |
| batch: CPU used | 0.37 (0.32–0.41) | 0.12 (0.10–0.13) | 0.20 (0.19–0.23) | 0.12 (0.10–0.13) |
| batch: p50 ms | 26.8 (21.0–33.2) | 14.8 (11.5–18.7) | 16.2 (14.6–19.7) | 15.0 (12.0–18.9) |
| batch: p99 ms | 86.8 (67.7–102.2) | 33.8 (25.3–49.1) | 36.7 (30.6–49.9) | 33.2 (24.5–50.6) |
| batch: typical RSS MB | 160 (159–163) | 64 (62–66) | 28 (27–29) | 24 (24–25) |
| batch: peak RSS MB | 162 (161–171) | 75 (73–77) | 32 (32–33) | 25 (24–26) |
| batch: container peak MB | 111 (109–120) | 37 (36–38) | 21 (21–22) | 20 (19–20) |
| batch: failed | 0 | 0 | 0 | 0 |

### CPU per request, paired ratios

| | Bun / Node | Go / Node | Rust / Node | Rust / Go | Bun / Go | Bun / Rust |
|---|---:|---:|---:|---:|---:|---:|
| small | 0.50× [0.46–0.54] | 0.65× [0.63–0.68] | 0.52× [0.50–0.54] | 0.80× [0.76–0.84] | 0.76× [0.70–0.83] | 0.96× [0.91–1.00] |
| large | 0.65× [0.63–0.68] | 0.60× [0.59–0.62] | 0.47× [0.45–0.48] | 0.78× [0.76–0.80] | 1.09× [1.06–1.11] | 1.39× [1.37–1.42] |
| batch | 0.32× [0.31–0.33] | 0.55× [0.54–0.57] | 0.32× [0.32–0.32] | 0.58× [0.56–0.59] | 0.58× [0.56–0.60] | 1.00× [0.96–1.03] |

## Cost of the AWS SDK default upload integrity (SHA-256 payload hash + CRC32)

CPU ms/req with the SDK defaults, and the change against the unsigned upload used everywhere else (ratio of medians). Bun's S3 client has no such option.

| | Node | Go | Rust |
|---|---:|---:|---:|
| small: CPU ms/req | 1.194 (1.173–1.252) | 0.790 (0.769–0.799) | 0.633 (0.631–0.651) |
| small: vs unsigned | +0.1% | -2.2% | +6.9% |
| large: CPU ms/req | 12.138 (12.033–12.143) | 7.107 (7.017–7.372) | 5.263 (5.221–5.325) |
| large: vs unsigned | +14.1% | +10.2% | +4.7% |
| batch: CPU ms/req | 25.082 (24.334–25.902) | 14.539 (14.049–15.029) | 7.887 (7.858–8.513) |
| batch: vs unsigned | +5.9% | +13.1% | +5.5% |

## Production-like (S3 40±20 ms, PG 2±1 ms, Redis 1 ms; 200 small + 6 large + 2 batch req/s, plus 15 s of 40 large/s every 50 s; 150 s; 2 GB)

| | Node | Bun | Go | Rust |
|---|---:|---:|---:|---:|
| CPU used | 0.53 (0.49–0.57) | 0.29 (0.25–0.32) | 0.31 (0.29–0.35) | 0.24 (0.22–0.27) |
| typical RSS MB | 214 (197–219) | 76 (74–79) | 72 (70–75) | 56 (54–59) |
| peak RSS MB | 265 (247–277) | 220 (153–265) | 99 (94–106) | 76 (73–81) |
| container peak MB | 219 (200–232) | 185 (120–232) | 92 (88–101) | 74 (71–78) |
| small p50 ms | 61 (58–67) | 54 (51–63) | 52 (51–61) | 51 (50–55) |
| small p99 ms | 171 (141–215) | 102 (85–160) | 92 (86–166) | 84 (79–107) |
| large p50 ms | 72 (67–77) | 65 (59–76) | 61 (58–71) | 58 (57–63) |
| large p99 ms | 187 (158–256) | 113 (90–158) | 102 (95–172) | 94 (85–116) |
| batch p50 ms | 103 (96–114) | 90 (83–107) | 85 (80–98) | 83 (81–88) |
| batch p99 ms | 236 (182–290) | 143 (122–205) | 127 (110–245) | 118 (105–148) |
| burst-large p50 ms | 95 (80–114) | 64 (60–80) | 62 (59–74) | 59 (56–64) |
| burst-large p99 ms | 276 (222–351) | 147 (109–229) | 148 (113–294) | 119 (100–181) |
| failed requests | 0 | 0 | 0 | 0 |
| requests not sent in time | 0 | 0 | 0 | 0 |
| runs ending in OOM kill / exit | 0 of 10 | 0 of 10 | 0 of 10 | 0 of 10 |


| | Bun / Node | Go / Node | Rust / Node | Rust / Go | Bun / Go | Bun / Rust |
|---|---:|---:|---:|---:|---:|---:|
| CPU used, paired ratio | 0.53× [0.51–0.55] | 0.59× [0.56–0.62] | 0.45× [0.43–0.47] | 0.76× [0.72–0.81] | 0.89× [0.87–0.93] | 1.17× [1.10–1.25] |

## Production-like with a 512 MB memory limit (200 small + 6 large + 2 batch req/s, plus 15 s of 40 large/s every 50 s; 150 s)

| | Node | Bun | Go | Rust |
|---|---:|---:|---:|---:|
| CPU used | 0.66 (0.65–0.67) | 0.30 (0.28–0.30) | 0.33 (0.32–0.34) | 0.26 (0.23–0.26) |
| typical RSS MB | 220 (196–220) | 77 (76–77) | 71 (71–73) | 58 (57–59) |
| peak RSS MB | 295 (268–322) | 225 (216–227) | 104 (100–106) | 78 (77–83) |
| container peak MB | 251 (224–278) | 189 (180–213) | 99 (98–105) | 75 (75–81) |
| small p50 ms | 78 (70–80) | 55 (53–56) | 55 (54–56) | 54 (51–55) |
| small p99 ms | 591 (350–737) | 111 (94–124) | 105 (100–202) | 102 (81–106) |
| large p50 ms | 87 (78–90) | 65 (62–66) | 62 (62–64) | 60 (58–64) |
| large p99 ms | 695 (392–777) | 124 (104–145) | 109 (107–182) | 107 (92–119) |
| batch p50 ms | 127 (124–129) | 92 (89–94) | 86 (86–90) | 87 (82–90) |
| batch p99 ms | 690 (359–782) | 148 (137–165) | 143 (129–249) | 120 (104–139) |
| burst-large p50 ms | 215 (167–230) | 67 (62–68) | 65 (63–69) | 63 (59–65) |
| burst-large p99 ms | 808 (578–1102) | 159 (144–196) | 174 (157–292) | 157 (106–216) |
| failed requests | 0 | 0 | 0 | 0 |
| requests not sent in time | 0 | 0 | 0 | 0 |
| runs ending in OOM kill / exit | 0 of 3 | 0 of 3 | 0 of 3 | 0 of 3 |


| | Bun / Node | Go / Node | Rust / Node | Rust / Go | Bun / Go | Bun / Rust |
|---|---:|---:|---:|---:|---:|---:|
| CPU used, paired ratio | 0.44× [0.43–0.45] | 0.50× [0.50–0.50] | 0.38× [0.36–0.40] | 0.77× [0.72–0.80] | 0.88× [0.85–0.90] | 1.15× [1.13–1.18] |

## Large emails with S3 held for 2 s (40 large req/s; 90 s)

| | Node | Bun | Go | Rust |
|---|---:|---:|---:|---:|
| CPU used | 0.38 (0.38–0.39) | 0.28 (0.28–0.29) | 0.21 (0.18–0.22) | 0.23 (0.23–0.23) |
| typical RSS MB | 519 (519–529) | 508 (504–511) | 198 (198–199) | 154 (154–155) |
| peak RSS MB | 559 (555–561) | 751 (740–781) | 205 (204–206) | 160 (160–161) |
| container peak MB | 511 (507–564) | 716 (705–746) | 195 (195–197) | 156 (156–163) |
| large p50 ms | 2018 (2018–2020) | 2015 (2015–2016) | 2012 (2010–2014) | 2015 (2015–2016) |
| large p99 ms | 2071 (2068–2073) | 2037 (2036–2038) | 2031 (2020–2035) | 2038 (2036–2046) |
| failed requests | 0 | 0 | 0 | 0 |
| requests not sent in time | 0 | 0 | 0 | 0 |
| runs ending in OOM kill / exit | 0 of 3 | 0 of 3 | 0 of 3 | 0 of 3 |


| | Bun / Node | Go / Node | Rust / Node | Rust / Go | Bun / Go | Bun / Rust |
|---|---:|---:|---:|---:|---:|---:|
| CPU used, paired ratio | 0.74× [0.73–0.75] | 0.53× [0.49–0.56] | 0.59× [0.59–0.60] | 1.12× [1.05–1.24] | 1.40× [1.30–1.53] | 1.25× [1.24–1.27] |

## Sustainable capacity per task (p99 <= 500 ms, no failures, production-like deps)

| | Node | Bun | Go | Rust |
|---|---:|---:|---:|---:|
| load factor k | 3.00 | 4.00 | 5.00 | 5.00 |
| req/s of the mix | 624 | 832 | 1040 | 1040 |
| server CPU at that load | 86% | 45% | 73% | 57% |
| load generator core, busiest step | 54% | 88% | 69% | 80% |
| tasks for the same traffic (Node = 1.00) | 1.00 | 0.75 | 0.60 | 0.60 |

## Environment check

Busiest the load generator core and the dependency cores got in any run, and the most CPU time the hypervisor took from the server core.

| set | load generator core | dependency cores | steal on server core |
|---|---:|---:|---:|
| main-small | 57% | 61% | 35.4% |
| main-large | 34% | 24% | 12.5% |
| main-batch | 22% | 26% | 10.6% |
| prodlike | 50% | 54% | 24.7% |
| lowmem | 43% | 45% | 15.0% |
| inflight | 31% | 28% | 12.1% |
