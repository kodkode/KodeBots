import { createContext, memo, useContext, useState, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { chartSvg, readChart } from "./chart.ts";
import { CodeBlock, MathText } from "./code.tsx";
import { isMath, markMath } from "./math.ts";
import { useOverlay } from "./overlay.ts";
import { callKey, readButton, readLive, type LiveValue, type PageButton } from "./page-button.ts";
import { api, door, type Bot } from "./api.ts";

// Avatars in the style the reference app uses: a flat shape in the Bot's colour with two tilted white
// eye bars. The shapes are drawn here from scratch; an uploaded picture replaces the face.
export const SHAPES: Record<string, { d: string; eye: [number, number]; scale: number }> = {
  circle: { d: "M96.0 50.0 L95.9 52.4 L95.7 54.8 L95.4 57.2 L95.0 59.6 L94.4 61.9 L93.7 64.2 L92.9 66.5 L92.0 68.7 L91.0 70.9 L89.8 73.0 L88.6 75.1 L87.2 77.0 L85.7 78.9 L84.2 80.8 L82.5 82.5 L80.8 84.2 L78.9 85.7 L77.0 87.2 L75.1 88.6 L73.0 89.8 L70.9 91.0 L68.7 92.0 L66.5 92.9 L64.2 93.7 L61.9 94.4 L59.6 95.0 L57.2 95.4 L54.8 95.7 L52.4 95.9 L50.0 96.0 L47.6 95.9 L45.2 95.7 L42.8 95.4 L40.4 95.0 L38.1 94.4 L35.8 93.7 L33.5 92.9 L31.3 92.0 L29.1 91.0 L27.0 89.8 L24.9 88.6 L23.0 87.2 L21.1 85.7 L19.2 84.2 L17.5 82.5 L15.8 80.8 L14.3 78.9 L12.8 77.0 L11.4 75.1 L10.2 73.0 L9.0 70.9 L8.0 68.7 L7.1 66.5 L6.3 64.2 L5.6 61.9 L5.0 59.6 L4.6 57.2 L4.3 54.8 L4.1 52.4 L4.0 50.0 L4.1 47.6 L4.3 45.2 L4.6 42.8 L5.0 40.4 L5.6 38.1 L6.3 35.8 L7.1 33.5 L8.0 31.3 L9.0 29.1 L10.2 27.0 L11.4 24.9 L12.8 23.0 L14.3 21.1 L15.8 19.2 L17.5 17.5 L19.2 15.8 L21.1 14.3 L23.0 12.8 L24.9 11.4 L27.0 10.2 L29.1 9.0 L31.3 8.0 L33.5 7.1 L35.8 6.3 L38.1 5.6 L40.4 5.0 L42.8 4.6 L45.2 4.3 L47.6 4.1 L50.0 4.0 L52.4 4.1 L54.8 4.3 L57.2 4.6 L59.6 5.0 L61.9 5.6 L64.2 6.3 L66.5 7.1 L68.7 8.0 L70.9 9.0 L73.0 10.2 L75.1 11.4 L77.0 12.8 L78.9 14.3 L80.8 15.8 L82.5 17.5 L84.2 19.2 L85.7 21.1 L87.2 23.0 L88.6 24.9 L89.8 27.0 L91.0 29.1 L92.0 31.3 L92.9 33.5 L93.7 35.8 L94.4 38.1 L95.0 40.4 L95.4 42.8 L95.7 45.2 L95.9 47.6Z", eye: [60.6, 37.6], scale: 1.0 },
  blob: { d: "M95.8 36.1 L96.0 38.2 L96.0 40.4 L95.8 42.6 L95.4 44.7 L94.9 46.8 L94.2 48.9 L93.4 50.9 L92.6 52.8 L91.6 54.7 L90.6 56.6 L89.5 58.4 L88.3 60.1 L87.1 61.8 L85.9 63.4 L84.7 65.0 L83.4 66.5 L82.1 68.1 L80.7 69.6 L79.3 71.0 L77.9 72.4 L76.4 73.8 L74.8 75.1 L73.2 76.4 L71.5 77.6 L69.7 78.8 L67.8 79.9 L65.9 80.8 L64.0 81.7 L61.9 82.4 L59.9 83.0 L57.8 83.5 L55.6 83.9 L53.5 84.1 L51.4 84.1 L49.2 84.0 L47.1 83.8 L45.1 83.5 L43.1 83.0 L41.1 82.4 L39.2 81.7 L37.4 81.0 L35.6 80.1 L33.9 79.2 L32.3 78.3 L30.7 77.3 L29.1 76.3 L27.6 75.2 L26.1 74.1 L24.7 73.1 L23.2 71.9 L21.7 70.8 L20.3 69.6 L18.8 68.4 L17.3 67.2 L15.9 65.9 L14.4 64.5 L13.0 63.1 L11.6 61.6 L10.3 59.9 L9.0 58.2 L7.8 56.4 L6.8 54.5 L5.9 52.5 L5.1 50.5 L4.5 48.3 L4.2 46.1 L4.0 43.9 L4.1 41.6 L4.4 39.4 L4.9 37.1 L5.7 35.0 L6.8 32.8 L8.0 30.8 L9.5 28.9 L11.2 27.1 L13.0 25.5 L15.0 24.0 L17.1 22.7 L19.3 21.6 L21.6 20.6 L23.9 19.8 L26.2 19.2 L28.5 18.7 L30.8 18.3 L33.0 18.0 L35.2 17.9 L37.3 17.8 L39.3 17.7 L41.3 17.7 L43.2 17.7 L45.0 17.6 L46.8 17.6 L48.6 17.5 L50.4 17.4 L52.1 17.3 L53.9 17.1 L55.7 16.9 L57.6 16.7 L59.5 16.5 L61.4 16.2 L63.5 16.1 L65.6 15.9 L67.7 15.9 L69.9 15.9 L72.1 16.1 L74.4 16.4 L76.6 16.8 L78.9 17.3 L81.1 18.1 L83.2 19.0 L85.2 20.1 L87.1 21.3 L88.8 22.8 L90.4 24.3 L91.8 26.0 L93.0 27.9 L94.1 29.8 L94.9 31.8 L95.4 33.9Z", eye: [64.1, 36.0], scale: 0.83 },
  square: { d: "M90.9 41.3 L91.4 43.4 L91.9 45.6 L92.3 47.8 L92.8 50.0 L93.4 52.3 L93.9 54.6 L94.5 57.0 L95.1 59.6 L95.5 62.2 L95.9 64.9 L96.0 67.7 L95.8 70.4 L95.3 73.1 L94.4 75.7 L93.2 78.0 L91.5 80.2 L89.5 82.0 L87.3 83.6 L84.8 84.8 L82.3 85.9 L79.7 86.6 L77.1 87.3 L74.5 87.8 L72.1 88.3 L69.7 88.7 L67.4 89.1 L65.2 89.6 L63.0 90.0 L60.8 90.5 L58.7 90.9 L56.6 91.4 L54.4 91.9 L52.2 92.3 L50.0 92.8 L47.7 93.4 L45.4 93.9 L43.0 94.5 L40.4 95.1 L37.8 95.5 L35.1 95.9 L32.3 96.0 L29.6 95.8 L26.9 95.3 L24.3 94.4 L22.0 93.2 L19.8 91.5 L18.0 89.5 L16.4 87.3 L15.2 84.8 L14.1 82.3 L13.4 79.7 L12.7 77.1 L12.2 74.5 L11.7 72.1 L11.3 69.7 L10.9 67.4 L10.4 65.2 L10.0 63.0 L9.5 60.8 L9.1 58.7 L8.6 56.6 L8.1 54.4 L7.7 52.2 L7.2 50.0 L6.6 47.7 L6.1 45.4 L5.5 43.0 L4.9 40.4 L4.5 37.8 L4.1 35.1 L4.0 32.3 L4.2 29.6 L4.7 26.9 L5.6 24.3 L6.8 22.0 L8.5 19.8 L10.5 18.0 L12.7 16.4 L15.2 15.2 L17.7 14.1 L20.3 13.4 L22.9 12.7 L25.5 12.2 L27.9 11.7 L30.3 11.3 L32.6 10.9 L34.8 10.4 L37.0 10.0 L39.2 9.5 L41.3 9.1 L43.4 8.6 L45.6 8.1 L47.8 7.7 L50.0 7.2 L52.3 6.6 L54.6 6.1 L57.0 5.5 L59.6 4.9 L62.2 4.5 L64.9 4.1 L67.7 4.0 L70.4 4.2 L73.1 4.7 L75.7 5.6 L78.0 6.8 L80.2 8.5 L82.0 10.5 L83.6 12.7 L84.8 15.2 L85.9 17.7 L86.6 20.3 L87.3 22.9 L87.8 25.5 L88.3 27.9 L88.7 30.3 L89.1 32.6 L89.6 34.8 L90.0 37.0 L90.5 39.2Z", eye: [62.9, 34.8], scale: 1.0 },
  pill: { d: "M95.8 43.6 L96.0 46.0 L96.0 48.4 L95.7 50.8 L95.3 53.2 L94.6 55.5 L93.7 57.7 L92.5 59.8 L91.2 61.8 L89.7 63.7 L88.1 65.4 L86.3 66.9 L84.4 68.3 L82.3 69.4 L80.2 70.4 L78.1 71.1 L75.9 71.7 L73.6 72.0 L71.5 72.2 L69.7 72.6 L67.8 72.8 L66.1 73.0 L64.6 73.3 L63.0 73.5 L61.5 73.6 L60.1 73.9 L58.8 74.1 L57.4 74.3 L56.1 74.4 L54.8 74.7 L53.5 74.9 L52.2 75.0 L50.9 75.1 L49.6 75.4 L48.2 75.6 L46.8 75.8 L45.4 75.9 L44.0 76.2 L42.4 76.4 L40.9 76.6 L39.1 76.9 L37.3 77.1 L35.5 77.3 L33.4 77.7 L31.1 78.0 L28.9 78.1 L26.6 77.9 L24.3 77.6 L22.0 77.0 L19.8 76.3 L17.6 75.3 L15.6 74.1 L13.6 72.7 L11.8 71.2 L10.2 69.4 L8.7 67.5 L7.4 65.5 L6.2 63.4 L5.4 61.1 L4.7 58.8 L4.2 56.4 L4.0 54.0 L4.0 51.6 L4.3 49.2 L4.7 46.8 L5.4 44.5 L6.3 42.3 L7.5 40.2 L8.8 38.2 L10.3 36.3 L11.9 34.6 L13.7 33.1 L15.6 31.7 L17.7 30.6 L19.8 29.6 L21.9 28.9 L24.1 28.3 L26.4 28.0 L28.5 27.8 L30.3 27.4 L32.2 27.2 L33.9 27.0 L35.4 26.7 L37.0 26.5 L38.5 26.4 L39.9 26.1 L41.2 25.9 L42.6 25.7 L43.9 25.6 L45.2 25.3 L46.5 25.1 L47.8 25.0 L49.1 24.9 L50.4 24.6 L51.8 24.4 L53.2 24.2 L54.6 24.1 L56.0 23.8 L57.6 23.6 L59.1 23.4 L60.9 23.1 L62.7 22.9 L64.5 22.7 L66.6 22.3 L68.9 22.0 L71.1 21.9 L73.4 22.1 L75.7 22.4 L78.0 23.0 L80.2 23.7 L82.4 24.7 L84.4 25.9 L86.4 27.3 L88.2 28.8 L89.8 30.6 L91.3 32.5 L92.6 34.5 L93.8 36.6 L94.6 38.9 L95.3 41.2Z", eye: [65.6, 38.8], scale: 0.68 },
  triangle: { d: "M90.2 60.3 L91.4 62.5 L92.6 64.9 L93.8 67.4 L94.7 70.1 L95.5 72.8 L95.9 75.6 L96.0 78.4 L95.6 81.2 L94.8 83.8 L93.5 86.1 L91.8 88.2 L89.8 89.9 L87.4 91.3 L84.7 92.3 L81.9 92.9 L79.1 93.2 L76.3 93.3 L73.5 93.2 L70.9 93.0 L68.4 92.7 L66.0 92.4 L63.8 92.1 L61.7 91.8 L59.7 91.6 L57.8 91.4 L56.0 91.2 L54.2 91.1 L52.4 90.9 L50.7 90.8 L48.9 90.6 L47.2 90.5 L45.5 90.4 L43.7 90.3 L41.9 90.2 L40.0 90.2 L38.1 90.1 L36.1 90.0 L34.0 90.0 L31.8 90.0 L29.4 89.9 L26.9 89.9 L24.2 89.8 L21.5 89.5 L18.7 89.0 L15.9 88.3 L13.3 87.3 L10.8 85.9 L8.6 84.2 L6.8 82.2 L5.4 79.9 L4.5 77.4 L4.0 74.8 L4.0 72.0 L4.5 69.2 L5.3 66.5 L6.4 63.9 L7.8 61.4 L9.3 59.0 L10.8 56.9 L12.3 54.9 L13.7 53.0 L15.1 51.2 L16.4 49.5 L17.5 47.9 L18.7 46.4 L19.7 44.9 L20.8 43.4 L21.8 41.9 L22.8 40.5 L23.8 39.0 L24.7 37.6 L25.7 36.1 L26.7 34.7 L27.6 33.1 L28.6 31.6 L29.7 29.9 L30.7 28.2 L31.8 26.4 L32.9 24.5 L34.1 22.5 L35.4 20.3 L36.9 18.1 L38.5 15.9 L40.3 13.7 L42.3 11.6 L44.5 9.8 L46.9 8.4 L49.5 7.3 L52.1 6.8 L54.8 6.7 L57.4 7.1 L60.0 8.1 L62.4 9.5 L64.5 11.2 L66.5 13.3 L68.2 15.6 L69.7 18.0 L71.0 20.5 L72.1 22.9 L73.1 25.2 L74.0 27.4 L74.8 29.5 L75.7 31.4 L76.5 33.2 L77.2 35.0 L78.0 36.7 L78.8 38.3 L79.5 39.9 L80.3 41.5 L81.0 43.1 L81.8 44.6 L82.6 46.2 L83.4 47.8 L84.2 49.4 L85.1 51.0 L86.0 52.7 L86.9 54.5 L87.9 56.3 L89.0 58.2Z", eye: [55.9, 52.4], scale: 1.0 },
  hex: { d: "M95.5 61.4 L94.8 63.7 L93.7 65.9 L92.3 67.9 L90.7 69.9 L89.1 71.7 L87.4 73.4 L85.8 75.1 L84.2 76.7 L82.6 78.3 L81.0 80.0 L79.5 81.6 L77.9 83.2 L76.3 84.9 L74.7 86.6 L73.0 88.3 L71.3 90.0 L69.4 91.6 L67.4 93.1 L65.2 94.3 L62.9 95.1 L60.5 95.6 L58.1 95.7 L55.6 95.6 L53.2 95.2 L50.8 94.7 L48.5 94.1 L46.2 93.5 L44.0 93.0 L41.8 92.4 L39.6 91.9 L37.4 91.3 L35.2 90.8 L32.9 90.2 L30.7 89.7 L28.3 89.1 L26.0 88.4 L23.7 87.6 L21.4 86.6 L19.3 85.3 L17.4 83.8 L15.8 81.9 L14.4 79.9 L13.3 77.6 L12.4 75.3 L11.7 73.0 L11.0 70.7 L10.4 68.5 L9.8 66.2 L9.2 64.1 L8.5 61.9 L7.9 59.7 L7.3 57.5 L6.6 55.3 L6.0 53.1 L5.3 50.8 L4.7 48.4 L4.2 46.0 L4.0 43.5 L4.1 41.1 L4.5 38.6 L5.2 36.3 L6.3 34.1 L7.7 32.1 L9.3 30.1 L10.9 28.3 L12.6 26.6 L14.2 24.9 L15.8 23.3 L17.4 21.7 L19.0 20.0 L20.5 18.4 L22.1 16.8 L23.7 15.1 L25.3 13.4 L27.0 11.7 L28.7 10.0 L30.6 8.4 L32.6 6.9 L34.8 5.7 L37.1 4.9 L39.5 4.4 L41.9 4.3 L44.4 4.4 L46.8 4.8 L49.2 5.3 L51.5 5.9 L53.8 6.5 L56.0 7.0 L58.2 7.6 L60.4 8.1 L62.6 8.7 L64.8 9.2 L67.1 9.8 L69.3 10.3 L71.7 10.9 L74.0 11.6 L76.3 12.4 L78.6 13.4 L80.7 14.7 L82.6 16.2 L84.2 18.1 L85.6 20.1 L86.7 22.4 L87.6 24.7 L88.3 27.0 L89.0 29.3 L89.6 31.5 L90.2 33.8 L90.8 35.9 L91.5 38.1 L92.1 40.3 L92.7 42.5 L93.4 44.7 L94.0 46.9 L94.7 49.2 L95.3 51.6 L95.8 54.0 L96.0 56.5 L95.9 58.9Z", eye: [61.3, 36.7], scale: 1.0 },
  cloud: { d: "M94.9 49.5 L95.5 51.6 L95.9 53.8 L96.0 56.0 L95.9 58.2 L95.5 60.4 L94.9 62.5 L94.1 64.6 L93.1 66.7 L91.8 68.6 L90.4 70.4 L88.8 72.1 L87.0 73.6 L85.0 74.9 L82.9 76.1 L80.8 77.1 L78.5 78.0 L76.1 78.6 L73.8 79.0 L71.4 79.3 L69.1 79.6 L67.2 80.1 L65.4 81.1 L63.8 82.3 L62.0 83.5 L60.1 84.5 L58.2 85.4 L56.1 86.1 L54.0 86.6 L51.8 86.9 L49.6 87.1 L47.4 87.0 L45.2 86.8 L43.0 86.4 L40.9 85.8 L38.8 85.0 L36.9 84.1 L35.1 83.0 L33.4 81.8 L31.8 80.4 L30.3 79.1 L28.7 78.0 L26.8 77.3 L24.6 76.8 L22.4 76.3 L20.1 75.6 L17.9 74.7 L15.9 73.7 L13.9 72.5 L12.1 71.1 L10.4 69.5 L8.9 67.9 L7.5 66.1 L6.4 64.2 L5.5 62.2 L4.8 60.1 L4.3 58.0 L4.0 55.9 L4.0 53.7 L4.2 51.6 L4.6 49.5 L5.3 47.4 L6.2 45.4 L7.2 43.5 L8.5 41.7 L9.9 40.0 L11.5 38.5 L13.0 37.0 L14.2 35.5 L14.8 33.7 L15.2 31.8 L15.6 29.9 L16.3 28.0 L17.2 26.1 L18.2 24.4 L19.4 22.7 L20.9 21.1 L22.4 19.7 L24.2 18.4 L26.0 17.2 L28.0 16.2 L30.0 15.4 L32.2 14.8 L34.4 14.3 L36.6 14.1 L38.9 14.0 L41.1 14.1 L43.3 14.4 L45.5 14.8 L47.6 15.2 L49.6 15.3 L51.6 14.9 L53.7 14.2 L56.0 13.6 L58.2 13.2 L60.6 13.0 L62.9 12.9 L65.3 13.1 L67.6 13.5 L69.9 14.0 L72.1 14.8 L74.3 15.7 L76.3 16.8 L78.2 18.1 L80.0 19.5 L81.6 21.1 L83.0 22.8 L84.2 24.6 L85.2 26.5 L86.0 28.4 L86.6 30.5 L87.0 32.5 L87.2 34.6 L87.4 36.6 L88.0 38.4 L89.1 40.1 L90.5 41.7 L91.9 43.5 L93.1 45.4 L94.1 47.4Z", eye: [61.4, 38.7], scale: 0.9 },
  drop: { d: "M90.4 55.6 L90.4 57.7 L90.2 59.8 L89.9 61.9 L89.6 64.0 L89.1 66.0 L88.5 68.1 L87.7 70.1 L86.9 72.0 L86.0 73.9 L85.0 75.8 L83.9 77.6 L82.7 79.3 L81.4 81.0 L80.1 82.6 L78.6 84.2 L77.1 85.6 L75.4 87.0 L73.8 88.3 L72.0 89.5 L70.2 90.6 L68.4 91.6 L66.5 92.5 L64.5 93.3 L62.5 94.0 L60.5 94.6 L58.4 95.1 L56.3 95.5 L54.2 95.8 L52.1 95.9 L50.0 96.0 L47.9 95.9 L45.8 95.8 L43.7 95.5 L41.6 95.1 L39.5 94.6 L37.5 94.0 L35.5 93.3 L33.6 92.5 L31.7 91.6 L29.8 90.6 L28.0 89.5 L26.2 88.3 L24.6 87.0 L23.0 85.6 L21.4 84.2 L20.0 82.6 L18.6 81.0 L17.3 79.3 L16.1 77.6 L15.0 75.8 L14.0 73.9 L13.1 72.0 L12.3 70.1 L11.6 68.1 L11.0 66.0 L10.5 64.0 L10.1 61.9 L9.8 59.8 L9.6 57.7 L9.6 55.6 L9.6 53.5 L9.7 51.3 L9.8 49.2 L10.0 47.1 L10.2 44.9 L10.4 42.7 L10.7 40.5 L10.9 38.2 L11.1 35.8 L11.4 33.3 L11.6 30.6 L11.9 27.9 L12.1 24.9 L12.4 21.7 L12.8 18.3 L13.3 14.8 L14.2 11.4 L15.7 8.4 L17.8 6.1 L20.6 4.6 L23.7 4.0 L27.2 4.2 L30.6 5.1 L34.0 6.2 L37.1 7.4 L40.0 8.5 L42.7 9.5 L45.3 10.5 L47.7 11.4 L50.0 12.2 L52.2 13.1 L54.4 13.9 L56.5 14.6 L58.5 15.4 L60.6 16.2 L62.6 16.9 L64.5 17.7 L66.5 18.6 L68.4 19.5 L70.2 20.6 L72.0 21.7 L73.8 22.9 L75.4 24.2 L77.1 25.5 L78.6 27.0 L80.1 28.5 L81.4 30.1 L82.7 31.8 L83.9 33.6 L85.0 35.4 L86.0 37.2 L86.9 39.1 L87.7 41.1 L88.5 43.1 L89.1 45.1 L89.6 47.2 L89.9 49.3 L90.2 51.4 L90.4 53.5Z", eye: [55.9, 44.7], scale: 0.98 },
  sparkle: { d: "M96.0 56.5 L95.3 58.8 L93.9 61.0 L92.1 62.9 L89.8 64.5 L87.4 65.9 L85.1 67.1 L82.9 68.3 L81.0 69.4 L79.3 70.5 L77.6 71.6 L76.1 72.7 L74.6 73.8 L73.2 74.8 L71.7 75.9 L70.3 77.0 L68.9 78.0 L67.5 79.1 L66.1 80.2 L64.6 81.4 L63.1 82.5 L61.6 83.8 L60.1 85.1 L58.5 86.7 L56.8 88.5 L55.0 90.4 L53.0 92.3 L50.8 94.0 L48.4 95.3 L46.0 96.0 L43.5 96.0 L41.2 95.3 L39.0 93.9 L37.1 92.1 L35.5 89.8 L34.1 87.4 L32.9 85.1 L31.7 82.9 L30.6 81.0 L29.5 79.3 L28.4 77.6 L27.3 76.1 L26.2 74.6 L25.2 73.2 L24.1 71.7 L23.0 70.3 L22.0 68.9 L20.9 67.5 L19.8 66.1 L18.6 64.6 L17.5 63.1 L16.2 61.6 L14.9 60.1 L13.3 58.5 L11.5 56.8 L9.6 55.0 L7.7 53.0 L6.0 50.8 L4.7 48.4 L4.0 46.0 L4.0 43.5 L4.7 41.2 L6.1 39.0 L7.9 37.1 L10.2 35.5 L12.6 34.1 L14.9 32.9 L17.1 31.7 L19.0 30.6 L20.7 29.5 L22.4 28.4 L23.9 27.3 L25.4 26.2 L26.8 25.2 L28.3 24.1 L29.7 23.0 L31.1 22.0 L32.5 20.9 L33.9 19.8 L35.4 18.6 L36.9 17.5 L38.4 16.2 L39.9 14.9 L41.5 13.3 L43.2 11.5 L45.0 9.6 L47.0 7.7 L49.2 6.0 L51.6 4.7 L54.0 4.0 L56.5 4.0 L58.8 4.7 L61.0 6.1 L62.9 7.9 L64.5 10.2 L65.9 12.6 L67.1 14.9 L68.3 17.1 L69.4 19.0 L70.5 20.7 L71.6 22.4 L72.7 23.9 L73.8 25.4 L74.8 26.8 L75.9 28.3 L77.0 29.7 L78.0 31.1 L79.1 32.5 L80.2 33.9 L81.4 35.4 L82.5 36.9 L83.8 38.4 L85.1 39.9 L86.7 41.5 L88.5 43.2 L90.4 45.0 L92.3 47.0 L94.0 49.2 L95.3 51.6 L96.0 54.0Z", eye: [53.9, 45.4], scale: 1.0 },
  clover: { d: "M86.2 56.4 L86.4 58.4 L87.4 60.7 L88.4 63.2 L89.1 65.8 L89.5 68.4 L89.7 71.1 L89.5 73.8 L89.1 76.4 L88.4 78.9 L87.4 81.4 L86.2 83.8 L84.8 86.0 L83.1 88.0 L81.2 89.9 L79.1 91.5 L76.8 92.9 L74.4 94.1 L71.9 95.0 L69.4 95.6 L66.7 95.9 L64.1 96.0 L61.4 95.8 L58.8 95.3 L56.3 94.5 L53.8 93.4 L51.5 92.1 L49.3 90.6 L47.3 88.8 L45.4 87.1 L43.6 86.2 L41.6 86.4 L39.3 87.4 L36.8 88.4 L34.2 89.1 L31.6 89.5 L28.9 89.7 L26.2 89.5 L23.6 89.1 L21.1 88.4 L18.6 87.4 L16.2 86.2 L14.0 84.8 L12.0 83.1 L10.1 81.2 L8.5 79.1 L7.1 76.8 L5.9 74.4 L5.0 71.9 L4.4 69.4 L4.1 66.7 L4.0 64.1 L4.2 61.4 L4.7 58.8 L5.5 56.3 L6.6 53.8 L7.9 51.5 L9.4 49.3 L11.2 47.3 L12.9 45.4 L13.8 43.6 L13.6 41.6 L12.6 39.3 L11.6 36.8 L10.9 34.2 L10.5 31.6 L10.3 28.9 L10.5 26.2 L10.9 23.6 L11.6 21.1 L12.6 18.6 L13.8 16.2 L15.2 14.0 L16.9 12.0 L18.8 10.1 L20.9 8.5 L23.2 7.1 L25.6 5.9 L28.1 5.0 L30.6 4.4 L33.3 4.1 L35.9 4.0 L38.6 4.2 L41.2 4.7 L43.7 5.5 L46.2 6.6 L48.5 7.9 L50.7 9.4 L52.7 11.2 L54.6 12.9 L56.4 13.8 L58.4 13.6 L60.7 12.6 L63.2 11.6 L65.8 10.9 L68.4 10.5 L71.1 10.3 L73.8 10.5 L76.4 10.9 L78.9 11.6 L81.4 12.6 L83.8 13.8 L86.0 15.2 L88.0 16.9 L89.9 18.8 L91.5 20.9 L92.9 23.2 L94.1 25.6 L95.0 28.1 L95.6 30.6 L95.9 33.3 L96.0 35.9 L95.8 38.6 L95.3 41.2 L94.5 43.7 L93.4 46.2 L92.1 48.5 L90.6 50.7 L88.8 52.7 L87.1 54.6Z", eye: [62.9, 34.8], scale: 1.0 },
  bloom: { d: "M93.6 51.0 L94.8 53.3 L95.5 55.7 L95.9 58.2 L96.0 60.7 L95.7 63.1 L95.0 65.5 L94.1 67.7 L92.8 69.8 L91.2 71.7 L89.3 73.4 L87.1 74.8 L84.7 75.9 L82.3 76.8 L80.3 77.8 L79.0 79.5 L78.3 81.8 L77.5 84.3 L76.5 86.7 L75.1 88.9 L73.5 90.8 L71.6 92.4 L69.5 93.7 L67.3 94.7 L64.9 95.4 L62.5 95.8 L60.0 95.7 L57.5 95.4 L55.1 94.6 L52.7 93.5 L50.5 92.1 L48.4 91.1 L46.3 91.0 L44.1 91.8 L41.6 92.8 L39.1 93.5 L36.6 93.8 L34.1 93.8 L31.6 93.4 L29.3 92.6 L27.1 91.6 L25.1 90.2 L23.2 88.5 L21.7 86.6 L20.4 84.5 L19.4 82.1 L18.8 79.6 L18.4 77.0 L17.9 74.7 L16.8 72.9 L14.9 71.5 L12.7 70.3 L10.5 68.8 L8.6 67.1 L7.0 65.1 L5.8 63.0 L4.8 60.7 L4.2 58.3 L4.0 55.9 L4.1 53.4 L4.6 51.0 L5.4 48.6 L6.6 46.4 L8.1 44.3 L9.9 42.4 L11.5 40.6 L12.4 38.6 L12.3 36.3 L11.9 33.8 L11.6 31.2 L11.7 28.6 L12.2 26.2 L13.1 23.8 L14.3 21.6 L15.7 19.7 L17.4 17.9 L19.4 16.4 L21.5 15.2 L23.9 14.3 L26.4 13.8 L28.9 13.6 L31.6 13.9 L34.1 14.1 L36.2 13.7 L37.9 12.3 L39.6 10.4 L41.5 8.5 L43.5 6.9 L45.8 5.7 L48.1 4.9 L50.5 4.4 L53.0 4.2 L55.4 4.4 L57.8 5.0 L60.1 5.9 L62.3 7.1 L64.3 8.7 L66.0 10.6 L67.5 12.7 L68.9 14.9 L70.5 16.4 L72.5 17.1 L75.1 17.2 L77.7 17.4 L80.3 18.0 L82.6 18.9 L84.8 20.2 L86.7 21.7 L88.4 23.5 L89.8 25.5 L90.9 27.7 L91.7 30.0 L92.1 32.5 L92.2 35.0 L91.9 37.6 L91.2 40.1 L90.3 42.5 L90.0 44.7 L90.7 46.8 L92.1 48.8Z", eye: [60.7, 39.1], scale: 1.0 },
  splat: { d: "M96.0 59.8 L95.0 62.1 L93.1 64.0 L90.5 65.6 L87.5 66.7 L84.1 67.4 L80.9 67.8 L77.9 68.1 L75.3 68.4 L73.4 68.9 L72.0 69.8 L71.3 71.3 L70.9 73.3 L70.9 75.8 L70.9 78.8 L70.9 82.1 L70.5 85.5 L69.7 88.7 L68.4 91.4 L66.7 93.5 L64.5 94.7 L62.1 95.0 L59.4 94.3 L56.8 92.9 L54.3 90.8 L52.0 88.3 L50.0 85.6 L48.3 83.2 L46.7 81.1 L45.3 79.7 L43.8 79.0 L42.2 79.0 L40.3 79.8 L38.1 81.0 L35.5 82.6 L32.6 84.1 L29.5 85.5 L26.4 86.4 L23.3 86.7 L20.7 86.2 L18.6 84.9 L17.1 82.9 L16.3 80.3 L16.3 77.3 L16.8 74.1 L17.9 70.9 L19.1 67.8 L20.4 65.1 L21.4 62.7 L21.9 60.8 L21.8 59.2 L21.0 57.8 L19.4 56.5 L17.2 55.2 L14.6 53.7 L11.7 52.0 L9.0 50.0 L6.6 47.7 L4.9 45.3 L4.0 42.7 L4.0 40.2 L5.0 37.9 L6.9 36.0 L9.5 34.4 L12.5 33.3 L15.9 32.6 L19.1 32.2 L22.1 31.9 L24.7 31.6 L26.6 31.1 L28.0 30.2 L28.7 28.7 L29.1 26.7 L29.1 24.2 L29.1 21.2 L29.1 17.9 L29.5 14.5 L30.3 11.3 L31.6 8.6 L33.3 6.5 L35.5 5.3 L37.9 5.0 L40.6 5.7 L43.2 7.1 L45.7 9.2 L48.0 11.7 L50.0 14.4 L51.7 16.8 L53.3 18.9 L54.7 20.3 L56.2 21.0 L57.8 21.0 L59.7 20.2 L61.9 19.0 L64.5 17.4 L67.4 15.9 L70.5 14.5 L73.6 13.6 L76.7 13.3 L79.3 13.8 L81.4 15.1 L82.9 17.1 L83.7 19.7 L83.7 22.7 L83.2 25.9 L82.1 29.1 L80.9 32.2 L79.6 34.9 L78.6 37.3 L78.1 39.2 L78.2 40.8 L79.0 42.2 L80.6 43.5 L82.8 44.8 L85.4 46.3 L88.3 48.0 L91.0 50.0 L93.4 52.3 L95.1 54.7 L96.0 57.3Z", eye: [61.3, 37.0], scale: 1.0 },
  pentagon: { d: "M95.4 43.6 L95.0 46.0 L94.7 48.3 L94.3 50.6 L94.0 52.8 L93.7 55.0 L93.4 57.2 L93.1 59.4 L92.8 61.6 L92.5 63.8 L92.2 66.1 L91.9 68.4 L91.5 70.8 L91.2 73.2 L90.6 75.7 L89.9 78.1 L88.9 80.5 L87.7 82.6 L86.1 84.6 L84.2 86.2 L82.1 87.6 L79.8 88.6 L77.4 89.4 L74.9 90.0 L72.5 90.5 L70.1 90.9 L67.8 91.3 L65.6 91.7 L63.3 92.0 L61.2 92.4 L59.0 92.8 L56.8 93.2 L54.6 93.6 L52.4 94.0 L50.2 94.4 L47.9 94.8 L45.5 95.3 L43.1 95.7 L40.6 95.9 L38.0 96.0 L35.5 95.8 L33.0 95.2 L30.7 94.3 L28.5 93.1 L26.6 91.5 L24.9 89.6 L23.4 87.6 L22.0 85.4 L20.9 83.3 L19.7 81.1 L18.7 79.0 L17.6 77.0 L16.6 75.0 L15.5 73.1 L14.5 71.1 L13.5 69.2 L12.4 67.2 L11.3 65.2 L10.2 63.2 L9.1 61.2 L8.0 59.0 L6.9 56.8 L5.8 54.5 L5.0 52.2 L4.4 49.7 L4.2 47.2 L4.3 44.7 L4.9 42.2 L5.8 39.9 L7.0 37.7 L8.5 35.6 L10.1 33.7 L11.8 31.9 L13.5 30.2 L15.1 28.5 L16.7 26.9 L18.3 25.3 L19.8 23.7 L21.4 22.1 L22.9 20.5 L24.5 18.9 L26.0 17.3 L27.6 15.6 L29.2 13.9 L30.8 12.2 L32.6 10.4 L34.5 8.7 L36.5 7.2 L38.6 5.9 L40.9 4.9 L43.4 4.2 L45.9 4.0 L48.4 4.2 L50.9 4.6 L53.3 5.4 L55.6 6.4 L57.8 7.4 L60.0 8.5 L62.1 9.5 L64.1 10.6 L66.2 11.5 L68.1 12.5 L70.1 13.5 L72.1 14.5 L74.1 15.4 L76.1 16.4 L78.2 17.4 L80.3 18.4 L82.5 19.4 L84.7 20.5 L86.9 21.8 L89.0 23.2 L90.9 24.9 L92.6 26.8 L93.9 28.9 L94.9 31.2 L95.5 33.6 L95.8 36.1 L95.8 38.7 L95.7 41.2Z", eye: [61.4, 39.8], scale: 1.0 },
};
// The reference's own colours, sampled from its picker (design/reference): black first, then ten vivid ones.
export const COLORS = ["#111111", "#94633d", "#ff2a3f", "#ff6a00", "#ff9800", "#00c96f", "#04bba8", "#1285ff", "#9359ff", "#ff309d", "#777777"];
const HEX = /^#[0-9a-f]{6}$/i;
const rgb = (hex: string) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
/** Contrast of white on a colour. */
const onWhite = (c: number[]) => {
  const [r, g, b] = c.map((x) => { const v = x / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
};
/** Text colour for words on a Bot's colour: white where it reads well enough (contrast 3:1 or more), else near black. */
export const onColor = (hex: string) => (!HEX.test(hex) || onWhite(rgb(hex)) >= 3 ? "#ffffff" : "#141414");
/** A Bot's colour behind running text (your messages): where the words are white, just dark enough for 4.5:1. */
export function behindText(hex: string) {
  if (!HEX.test(hex) || onColor(hex) !== "#ffffff") return hex;
  let c = rgb(hex);
  while (onWhite(c) < 4.5) c = c.map((x) => Math.floor(x * 0.98));
  return "#" + c.map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** True for a colour so dark it would vanish on the dark theme; such a Bot is drawn white with dark eyes there (see .avatar.inky). */
export const inky = (hex: string) => { const n = parseInt(hex.replace("#", ""), 16); return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 40; };

/** A Bot's face. It is alive: it breathes, blinks and glances about, each Bot in its own time (the timings come
 *  from its id, so they never move in step); a working Bot is livelier (see ".face.busy" in the styles).
 *  `still` is for the small shapes in a picker. */
export function Avatar({ bot, size = 32, still }: { bot: Pick<Bot, "id" | "name" | "color" | "shape" | "avatar">; size?: number; still?: boolean }) {
  const shape = SHAPES[bot.shape] ?? SHAPES.circle;
  const clip = `clip-${bot.id}-${size}`;
  let h = 7; for (const c of bot.id) h = (h * 31 + c.charCodeAt(0)) % 9973;
  const life = { "--delay": `${-(h % 37) / 10}s`, "--breath": `${2.6 + (h % 13) / 10}s`, "--blink": `${3.4 + (h % 29) / 10}s`, "--look": `${6.5 + (h % 43) / 10}s` } as CSSProperties;
  return (
    <svg className={"avatar" + (/^#[0-9a-f]{6}$/i.test(bot.color) && inky(bot.color) ? " inky" : "") + (still ? " still" : "")} style={life} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <defs><clipPath id={clip}><path d={shape.d} /></clipPath></defs>
      <path className="face-fill" d={shape.d} fill={bot.color} />
      {bot.avatar
        ? <image href={`/api/bots/${bot.id}/avatar?v=${bot.avatar}`} width="100" height="100" preserveAspectRatio="xMidYMid slice" clipPath={`url(#${clip})`} />
        : <g className="eyes" clipPath={`url(#${clip})`}><g className="eyes-move" transform={`translate(${shape.eye[0]} ${shape.eye[1]})`} fill="#fff"><g className="eyes-blink">
            {[[-8.5, 4.5], [8.5, -4.5]].map(([dx, dy]) => {
              const w = 10 * shape.scale, h = 22 * shape.scale;
              return <rect key={dx} x={-w / 2} y={-h / 2} width={w} height={h} rx={w / 2} transform={`translate(${dx * shape.scale} ${dy * shape.scale}) rotate(-24.0)`} />;
            })}
          </g></g></g>}
    </svg>
  );
}

const ICONS: Record<string, ReactNode> = {
  mail: <><rect x="3.5" y="5.5" width="17" height="13" rx="2" /><path d="m4.5 7.5 7.5 5.5 7.5-5.5" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  play: <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none" />,
  reply: <path d="M10 8 5 12.5l5 4.5M5.5 12.5H14a5 5 0 0 1 5 5V19" />,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></>,
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none" />,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1" /></>,
  star: <path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.500 9.7l5.900-.8Z" fill="currentColor" stroke="none" />,
  monitor: <><rect x="3" y="4.5" width="18" height="12" rx="2" /><path d="M8.5 20h7M12 16.500V20" /></>,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  plug: <path d="M9 3v5M15 3v5M6.500 8h11v3a5.500 5.500 0 0 1-11 0ZM12 16.500V21" />,
  file: <><path d="M7 3h7l4 4v14H7Z" /><path d="M14 3v4h4" /></>,
  dots: <><circle cx="5" cy="12" r="1.4" fill="currentColor" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /><circle cx="19" cy="12" r="1.4" fill="currentColor" /></>,
  chevron: <path d="m9 6 6 6-6 6" />,
  back: <path d="m15 6-6 6 6 6" />,
  wave: <path d="M5 10v4M9 6.500v11M13 9v6M17 4.500v15M21 10v4" />,
  clock: <><circle cx="12" cy="12" r="8.500" /><path d="M12 7.500V12l3 2" /></>,
  share: <><path d="M12 15V4M8 7.500 12 4l4 3.500" /><path d="M6 12v6.500a1.500 1.500 0 0 0 1.500 1.500h9a1.500 1.500 0 0 0 1.500-1.500V12" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="m11 12 8-8M16 7l2.500 2.500" /></>,
  chat: <path d="M5 5.500h14a1.500 1.500 0 0 1 1.500 1.500v9a1.500 1.500 0 0 1-1.500 1.500h-7l-4.500 3.500v-3.500H5A1.500 1.500 0 0 1 3.500 16V7A1.500 1.500 0 0 1 5 5.500Z" />,
  download: <path d="M12 4v11M7.5 11 12 15.5 16.5 11M5 19.5h14" />,
  copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" /></>,
  pin: <path d="M9 4h6l-1 6 3 3H7l3-3ZM12 13v7" />,
  pencil: <path d="M4.5 19.5 5.500 15 16 4.500l3.500 3.500L9 18.500ZM13.500 7l3.500 3.500" />,
  folder: <path d="M3.500 7A1.500 1.500 0 0 1 5 5.500h4.500l2 2.500H19A1.500 1.500 0 0 1 20.500 9.500V17a1.500 1.500 0 0 1-1.500 1.500H5A1.500 1.500 0 0 1 3.500 17Z" />,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.700-5.700l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.700 5.700l1-1" /></>,
  image: <><rect x="3.5" y="5" width="17" height="14" rx="2.500" /><circle cx="9" cy="10" r="1.6" /><path d="m5 17 5-4.500 4 3.500 2.500-2 3 2.500" /></>,
  phone: <path d="M6.5 4h3l1.5 4-2 1.500a11 11 0 0 0 5.500 5.500l1.500-2 4 1.500v3a1.500 1.500 0 0 1-1.500 1.500A14.500 14.500 0 0 1 5 5.500 1.500 1.500 0 0 1 6.500 4Z" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.500" />,
  up: <path d="m6 15 6-6 6 6" />,
  down: <path d="m6 9 6 6 6-6" />,
  sidebar: <><rect x="3" y="4.500" width="18" height="15" rx="2.500" /><path d="M9 4.500v15" /></>,
  speaker: <><path d="M4.500 9.500v5H8l4.500 4V5.500L8 9.500Z" /><path d="M15.500 9a4.300 4.300 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11" /></>,
  retry: <path d="M19 12a7 7 0 1 1-2.200-5.100M19 4v4h-4" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" /></>,
};
export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

/** A message box that starts at one line and grows with what is typed, up to about a third of the window.
 *  Measured again whenever its width changes too: measured once while the window was still narrow, an empty
 *  box would otherwise keep the height its wrapped placeholder had. */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "";
      if (!el.value) return; // one row, as the rows attribute says; a long placeholder must not stretch it
      el.style.height = Math.min(el.scrollHeight + 1, Math.max(120, Math.round(window.innerHeight * 0.3))) + "px";
    };
    fit();
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => { if (el.clientWidth !== width) { width = el.clientWidth; fit(); } });
    watch.observe(el);
    window.addEventListener("resize", fit);
    return () => { watch.disconnect(); window.removeEventListener("resize", fit); };
  }, [ref, value]);
}

export function Modal({ title, wide, tall, onClose, children }: { title: string; wide?: boolean; tall?: boolean; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useOverlay(box, onClose);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={"modal" + (wide ? " wide" : "") + (tall ? " tall" : "")} role="dialog" aria-modal="true" aria-label={title} ref={box}>
        <div className="modal-head"><h2>{title}</h2><button className="round quiet" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        {children}
      </div>
    </div>
  );
}

/** The outline of what is on its way. It shows only when the wait is long enough to notice. */
export function Loading({ rows = 4, chat }: { rows?: number; chat?: boolean }) {
  return <div className={"loading-lines" + (chat ? " chat-lines" : "")} role="status" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <i key={i} />)}</div>;
}

export type MenuItem = { label: string; onClick: () => void; danger?: boolean } | "-";
export function Menu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  // Placed by its real size, so a long menu or a long name near an edge stays whole on screen.
  const [at, setAt] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const r = ref.current!;
    setAt({ left: Math.max(8, Math.min(x, window.innerWidth - r.offsetWidth - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.offsetHeight - 8)) });
  }, [x, y, items.length]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close.current(); };
    // The arrows, Home, End and a first letter move through it, as in the Mac's own menus.
    const onKey = (e: KeyboardEvent) => {
      const list = [...(ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])], now = list.indexOf(document.activeElement as HTMLElement);
      const to = e.key === "ArrowDown" ? (now + 1) % list.length : e.key === "ArrowUp" ? (now <= 0 ? list.length : now) - 1 : e.key === "Home" ? 0 : e.key === "End" ? list.length - 1
        : e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey ? [...list.keys()].map((i) => (now + 1 + i) % list.length).find((i) => list[i].textContent!.toLowerCase().startsWith(e.key.toLowerCase())) ?? -1 : -2;
      if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); close.current(); }
      else if (to > -2) { e.preventDefault(); e.stopPropagation(); list[to]?.focus(); }
    };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("mousedown", away); window.removeEventListener("keydown", onKey, true); window.removeEventListener("blur", away);
      if (before?.isConnected && (document.activeElement === document.body || !document.activeElement)) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className="menu" ref={ref} style={at} role="menu" tabIndex={-1}>
      {items.map((it, i) => it === "-" ? <hr key={i} /> : (
        <button key={i} role="menuitem" className={it.danger ? "danger-text" : ""} onClick={() => { onClose(); it.onClick(); }}>{it.label}</button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="toggle-row">
      <span><span className="toggle-label">{label}</span>{hint && <span className="hint-text">{hint}</span>}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

// Bot-written Markdown (GitHub flavour, so tables work), rendered without anything that makes the browser fetch an address by itself.
// A remote image is a request to whatever address the Bot wrote, with whatever it put in that address,
// so images are shown as a link the user can choose to open instead.
export const Md = memo(function Md({ children, filters, onButton }: {
  children: string; /** In a Page: a long table gets a filter box, and button and live blocks are drawn. */ filters?: boolean;
  /** In a Page: what its buttons call. Without it (an earlier version of a Page) they are drawn but cannot be pressed. */ onButton?: (b: PageButton) => void;
}) {
  // The same components every time, so a table's filter keeps what was typed while the Page refreshes.
  const press = useRef(onButton); press.current = onButton;
  const components = useMemo(() => mdComponents(!!filters, onButton ? (b) => press.current?.(b) : undefined), [filters, !!onButton]);
  return <Markdown remarkPlugins={PLUGINS} components={components}>{markMath(children)}</Markdown>;
});
/** Models like to open with "###". On screen that is only a size, but a screen reader announces a level, so the levels in one text are
 *  told to it as they really nest: the largest heading used comes first, right under the chat's or Page's own title, and none is skipped. */
const headingLevels = () => (tree: any) => {
  const found: any[] = [], walk = (n: any) => { if (n.type === "heading") found.push(n); n.children?.forEach(walk); };
  walk(tree);
  const above: number[] = []; // the sizes the current heading sits under
  for (const h of found) {
    while (above.length && above.at(-1)! >= h.depth) above.pop();
    above.push(h.depth);
    h.data = { ...h.data, hProperties: { ...h.data?.hProperties, ariaLevel: above.length + 1 } };
  }
};
const PLUGINS = [remarkGfm, headingLevels];
/** The hint in a message box. A long name is cut here, by its own words: the box would cut a Hebrew one at its beginning. */
export const messageHint = (name: string) => { const c = [...name.trim()]; return `Message \u2068${c.length > 24 ? c.slice(0, 23).join("").trim() + "…" : c.join("")}\u2069`; };
/** The words inside a piece of parsed Markdown. */
const wordsIn = (node: any): string => node?.type === "text" ? node.value : (node?.children ?? []).map(wordsIn).join("");
/** The side a text reads from, by its first letter that has one (as `dir="auto"` does, but for a whole list). */
const sideOf = (text: string) => { const m = /[A-Za-z\u00C0-\u024F\u0370-\u052F]|[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/.exec(text)?.[0]; return m && m >= "\u0590" ? "rtl" : "ltr"; };
function mdComponents(filters: boolean, onButton?: (b: PageButton) => void): Components {
  // Each block starts from the side its own language reads from: Hebrew from the right, English from the left,
  // also when one message holds both. Code always reads from the left.
  const auto = (Tag: "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6") =>
    ({ node, ...props }: any) => <Tag dir="auto" {...props} />;
  // A list takes its side from its first words, and its items follow it, so its numbers and bullets sit there too.
  // (`dir="auto"` cannot do this: it skips any child that has a side of its own.)
  // The side is the one most of its items begin on: a Hebrew list whose first item opens with a file's name stays Hebrew.
  const side = (node: any) => {
    const items = (node?.children ?? []).filter((c: any) => c.tagName === "li").map(wordsIn).filter((t: string) => t.trim());
    return items.length ? (items.filter((t: string) => sideOf(t) === "rtl").length * 2 >= items.length ? "rtl" : "ltr") : sideOf(wordsIn(node));
  };
  const whole = (Tag: "ul" | "ol" | "blockquote") => ({ node, ...props }: any) => <Tag dir={side(node)} {...props} />;
  return {
        p: auto("p"), ul: whole("ul"), ol: whole("ol"), blockquote: whole("blockquote"),
        code: ({ node, children, ...props }: any) => typeof children === "string" && isMath(children) ? <MathText code={children} /> : <code {...props}>{children}</code>,
        h1: auto("h1"), h2: auto("h2"), h3: auto("h3"), h4: auto("h4"), h5: auto("h5"), h6: auto("h6"),
        // Tables, strikethrough and task lists come from GitHub-flavoured Markdown. A wide table scrolls
        // inside its own box rather than stretching the message.
        table: ({ children }) => filters ? <FilterTable>{children}</FilterTable> : <div className="md-table"><table dir="auto">{children}</table></div>,
        // A ```chart block is drawn as a chart (see chart.ts); anything else stays code.
        pre: ({ node, children }) => {
          const code = (node as any)?.children?.[0];
          if (code?.properties?.className?.includes?.("language-chart")) {
            const spec = readChart(String(code.children?.[0]?.value ?? ""));
            if (spec) return <figure className="md-chart" dangerouslySetInnerHTML={{ __html: chartSvg(spec, "var(--text)", "var(--line)") }} />;
          }
          if (filters && code?.properties?.className?.includes?.("language-live")) {
            const v = readLive(String(code.children?.[0]?.value ?? ""));
            if (v) return <LiveTile v={v} />;
          }
          if (filters && code?.properties?.className?.includes?.("language-button")) {
            const b = readButton(String(code.children?.[0]?.value ?? ""));
            if (b) return <p className="page-button"><button className="primary" disabled={!onButton} onClick={onButton && (() => onButton(b))}><Icon name="play" size={12} /> {b.label}</button></p>;
          }
          const lang = String((code?.properties?.className as string[] | undefined)?.find?.((c) => c.startsWith("language-")) ?? "").slice(9);
          return code?.tagName === "code" ? <CodeBlock text={wordsIn(code)} lang={lang} /> : <pre dir="ltr">{children}</pre>;
        },
        img: ({ src, alt }) => <a href={typeof src === "string" ? src : undefined} target="_blank" rel="noreferrer noopener">[image: {alt || "open"}]</a>,
        a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>,
  };
}

/** What a Page's live values show now, by `liveKey`. Absent (a chat, a Page whose reader keeps the snapshot): the saved values. */
export type LiveShown = { value?: string; why?: string; reading?: boolean };
export const LiveContext = createContext<Map<string, LiveShown> | null>(null);
export const liveKey = (v: LiveValue) => `${callKey(v.connector, v.tool, v.arguments)}\n${v.path}`;
const LIVE_WHY: Record<string, [string, string]> = {
  missing: ["not connected", "That app is not connected."],
  off: ["app is off", "That app is not switched on for this Bot."],
  rule: ["not always allowed", "This is read live only once you have answered \"Always allow\" for this tool, on the Mac. Ask the Bot to use it once in chat to get the card."],
  writes: ["changes things", "The app says this tool changes things there, so a Page never calls it by itself."],
  failed: ["no answer", "The app did not answer."],
  path: ["nothing at that place", "The app answered, but not with a value at the place this block names."],
  many: ["too many", "A Page reads at most 12 values live."],
};
/** A live value: a tile of one fixed size, so nothing on the Page moves when the answer arrives. */
function LiveTile({ v }: { v: LiveValue }) {
  const shown = useContext(LiveContext)?.get(liveKey(v));
  const live = shown?.value !== undefined, why = shown?.why ? LIVE_WHY[shown.why] : undefined;
  return (
    <div className={"page-live" + (live ? " on" : "")} title={`${v.connector} · ${v.tool}${why ? `. ${why[1]}` : ""}`}>
      <span className="live-label">{v.label}</span>
      <span className="live-value">{(live ? shown!.value : v.value) || "–"}</span>
      <span className="live-state">{live ? "Live" : shown?.reading ? "Reading…" : why ? `Saved · ${why[0]}` : "Saved"}</span>
    </div>
  );
}

/** A Page's table with more than six rows gets a box that shows only the rows containing what is typed. */
function FilterTable({ children }: { children: ReactNode }) {
  const box = useRef<HTMLTableElement>(null);
  const [q, setQ] = useState("");
  const [rows, setRows] = useState(0);
  useEffect(() => { setRows(box.current?.tBodies[0]?.rows.length ?? 0); }, [children]);
  useEffect(() => {
    const needle = q.trim().toLowerCase();
    for (const tr of Array.from(box.current?.tBodies[0]?.rows ?? [])) tr.style.display = !needle || tr.textContent?.toLowerCase().includes(needle) ? "" : "none";
  }, [q, children]);
  return (
    <div className="md-table-wrap">
      {rows > 6 && <input dir="auto" className="md-filter" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Filter ${rows} rows`} aria-label="Filter table rows" />}
      <div className="md-table"><table ref={box} dir="auto">{children}</table></div>
    </div>
  );
}

/** Dollars as the app shows them: cents below $100, whole dollars above, and a floor for tiny amounts. */
export const dollars = (x: number) => x === 0 ? "$0" : x < 0.01 ? "<$0.01" : x < 100 ? `$${x.toFixed(2)}` : `$${Math.round(x).toLocaleString()}`;

export const timeLabel = (ts: number) => {
  const d = new Date(ts), now = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return `Today ${time}`;
  const days = (now.getTime() - d.getTime()) / 86400_000;
  return `${d.toLocaleDateString([], days < 6 ? { weekday: "long" } : { month: "short", day: "numeric" })} ${time}`;
};

const IMAGE_NAME = /\.(png|jpe?g|gif|webp)$/i;
export const isImageName = (path: string) => IMAGE_NAME.test(path);
export const imageUrl = (path: string) => `/api/files/image?path=${encodeURIComponent(path)}`;

/** Workspace images shown in a conversation: small pictures you click to see large. Only the app's own
 *  workspace is ever loaded from; a picture that is gone (moved, deleted) leaves its name instead. */
export function Pictures({ paths }: { paths: string[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const [gone, setGone] = useState<string[]>([]);
  if (!paths?.length) return null;
  const shown = paths.filter((p) => !gone.includes(p));
  return (
    <div className={"pictures" + (paths.length === 1 ? " one" : "")}>
      {paths.map((p) => gone.includes(p)
        ? <span key={p} className="picture-gone">{p} is no longer in the workspace</span>
        : <button key={p} type="button" className="picture" onClick={() => setOpen(shown.indexOf(p))} title={p} aria-label={`Open ${p}`}>
            <img src={imageUrl(p)} alt={p.split("/").pop()} loading="lazy" onError={() => setGone((g) => [...g, p])} />
          </button>)}
      {open !== null && shown.length > 0 && <Viewer paths={shown} start={Math.min(open, shown.length - 1)} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Pictures full screen: arrows or the thumbnails move between them, a click zooms in, and the buttons at the
 *  top save or copy the one on show. Escape, the close button or a click beside the picture closes it. */
export function Viewer({ paths, start = 0, onClose }: { paths: string[]; start?: number; onClose: () => void }) {
  const [at, setAt] = useState(start);
  const [zoom, setZoom] = useState(false);
  const [note, setNote] = useState("");
  const path = paths[Math.min(at, paths.length - 1)];
  const step = (by: number) => { setZoom(false); setAt((i) => (i + by + paths.length) % paths.length); };
  const box = useRef<HTMLDivElement>(null);
  useOverlay(box, onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" && paths.length > 1) step(1);
      else if (e.key === "ArrowLeft" && paths.length > 1) step(-1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [paths.length]); // eslint-disable-line
  const say = (t: string) => { setNote(t); setTimeout(() => setNote(""), 1800); };
  // The copy is promised during the click and filled in when the picture has been turned into a PNG.
  const copy = () => {
    const png = fetch(imageUrl(path)).then((r) => r.blob()).then(async (b) => {
      if (b.type === "image/png") return b;
      const bmp = await createImageBitmap(b);
      const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
      c.getContext("2d")!.drawImage(bmp, 0, 0);
      return await new Promise<Blob>((res, rej) => c.toBlob((x) => (x ? res(x) : rej(new Error("no image"))), "image/png"));
    });
    navigator.clipboard.write([new ClipboardItem({ "image/png": png })]).then(() => say("Copied"), () => say("Could not copy"));
  };
  return (
    <div className="overlay lightbox" ref={box} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} role="dialog" aria-label={path}>
      <div className="viewer-bar">
        <span className="lightbox-name">{path}{paths.length > 1 ? `  ·  ${at + 1} of ${paths.length}` : ""}</span>
        <span className="viewer-note" role="status">{note}</span>
        {!door.limited && <button className="round" onClick={() => void reveal(path).catch((e) => say(e.message))} aria-label="Show in Finder" title="Show in Finder"><Icon name="folder" /></button>}
        <button className="round" onClick={copy} aria-label="Copy image" title="Copy image"><Icon name="copy" /></button>
        <a className="round as-button" href={imageUrl(path)} download={path.split("/").pop()} aria-label="Save image" title="Save image"><Icon name="download" /></a>
        <button className="round" onClick={onClose} aria-label="Close" title="Close (Esc)"><Icon name="x" /></button>
      </div>
      <div className={"viewer-stage" + (zoom ? " zoomed" : "")} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        {paths.length > 1 && <button className="round viewer-nav prev" onClick={() => step(-1)} aria-label="Previous"><Icon name="back" /></button>}
        <img src={imageUrl(path)} alt={path} onClick={() => setZoom((z) => !z)} />
        {paths.length > 1 && <button className="round viewer-nav next" onClick={() => step(1)} aria-label="Next"><Icon name="chevron" /></button>}
      </div>
      {paths.length > 1 && (
        <div className="viewer-thumbs">
          {paths.map((p, i) => <button key={p} className={i === at ? "on" : ""} onClick={() => { setZoom(false); setAt(i); }} aria-label={`Show ${p}`}><img src={imageUrl(p)} alt="" loading="lazy" /></button>)}
        </div>
      )}
    </div>
  );
}

export const fileSize = (n: number) => n < 1000 ? `${n} bytes` : n < 1_000_000 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} KB` : `${(n / 1_000_000).toFixed(1)} MB`;

const reveal = (path: string) => api("POST", "/api/files/reveal", { path });
/** Opens Finder with this file picked out. Left out when the app is used from another Mac: Finder would open where nobody sees it. */
export function ShowInFinder({ path, onError }: { path: string; onError: (m: string) => void }) {
  if (door.limited) return null;
  return <button onClick={() => void reveal(path).catch((e) => onError(e.message))}>Show in Finder</button>;
}

/** A file from the workspace, opened from a card or the Library: a picture large, text as text (Markdown drawn),
 *  anything else by its name and size. */
export function FilePreview({ path, onClose }: { path: string; onClose: () => void }) {
  const [file, setFile] = useState<{ size: number; binary: boolean; truncated: boolean; content: string; image: boolean } | null>(null);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const [unshown, setUnshown] = useState(""); // why Finder did not open
  useEffect(() => {
    let live = true;
    fetch(`/api/files?path=${encodeURIComponent(path)}`).then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error || "cannot read"); return d; })
      .then((d) => { if (live) setFile(d); }, (e) => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [path]);
  if (file?.image) return <Viewer paths={[path]} onClose={onClose} />;
  const name = path.split("/").pop() ?? path;
  return (
    <Modal title={name} wide onClose={onClose}>
      <p className="muted small crumbs">{path}{file ? ` · ${fileSize(file.size)}` : ""}</p>
      {err && <p className="error">{/ENOENT|no such/i.test(err) ? "This file is no longer in the workspace." : err}</p>}
      {!file && !err && <Loading rows={4} />}
      {file && (file.binary
        ? <p className="muted">This file is not text, so it cannot be shown here. It is in the Bots' workspace at <code>{path}</code>.</p>
        : /\.(md|markdown)$/i.test(name) ? <article className="page-view file-view"><Md>{file.content}</Md></article> : <pre className="file-view">{file.content}</pre>)}
      {file?.truncated && !file.binary && <p className="muted small">Only the first part is shown.</p>}
      {unshown && <p className="error" role="alert">{unshown}</p>}
      {file && (
        <div className="row end">
          <ShowInFinder path={path} onError={setUnshown} />
          {!file.binary && <button onClick={() => { void navigator.clipboard.writeText(file.content).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); }}>{copied ? "Copied" : "Copy text"}</button>}
        </div>
      )}
    </Modal>
  );
}

// A connected app's tile: its first letter on a colour of its own, the same on the Mac and the iPhone (Cards.swift).
// Not the app's real icon: connectors do not come with one.
const APP_TINTS: [RegExp, string][] = [[/gmail|google mail/, "#d5534a"], [/calendar/, "#5f8df0"], [/slack/, "#8b5cf6"]];
const APP_PALETTE = ["#d5534a", "#5f8df0", "#8b5cf6", "#1f9d6b", "#d9822b", "#0e9aa7", "#b8478b", "#6b7280"];
export function appTint(name: string): string {
  const n = name.trim().toLowerCase();
  const known = APP_TINTS.find(([re]) => re.test(n));
  if (known) return known[1];
  let sum = 0;
  for (const ch of n) sum += ch.codePointAt(0) ?? 0;
  return APP_PALETTE[sum % APP_PALETTE.length];
}
export function AppTile({ name, size = 36 }: { name: string; size?: number }) {
  const letter = [...name.trim()][0]?.toUpperCase() ?? "?";
  return <span className="app-icon" aria-hidden="true" style={{ background: appTint(name), width: size, height: size, borderRadius: Math.round(size * 0.26), fontSize: Math.round(size * 0.46) }}>{letter}</span>;
}
