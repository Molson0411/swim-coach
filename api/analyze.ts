import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  GoogleGenAI,
  createPartFromUri,
  createUserContent,
  type File as GeminiFile,
  Type,
} from "@google/genai";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getAdminDb, getAdminStorageBucket } from "../lib/firebase-admin.js";
import { FINA_BASE_TIMES, type FinaEvent, type FinaGender } from "../utils/finaBaseTimes.js";
import { computeLapKinematicProfile, type KinematicSummary } from "../utils/kinematics.js";
import { parseTimeToSeconds } from "../utils/timeParser.js";
import { handleCorsPreflight, setCorsHeaders } from "./cors.js";

type AnalysisMode = "A" | "B";

type AnalysisReport = {
  mode: AnalysisMode;
  impression?: string;
  stroke?: string;
  findings?: {
    metaphor: string;
    analysis: string;
  }[];
  suggestions?: {
    mnemonic: string;
    drill: {
      name: string;
      purpose: string;
    };
  }[];
  metrics?: {
    swolf: number | null;
    dps: number | null;
    css?: string | null;
    finaPoints?: number;
    analysis: string;
  };
  performanceMetrics?: {
    swolf: number | null;
    dps: number | null;
    css?: string | null;
    finaPoints?: number;
    analysis: string;
  };
  trainingPlan?: {
    warmup: string;
    drills: string;
    mainSet: string;
    coolDown: string;
  };
  kinematicDiagnostics?: {
    phaseAnalysis: string;
    pacingStrategy: string;
    fatigueAssessment: string;
    occlusionNote?: string | null;
    estimatedStrokeRate?: string | null;
  } | null;
  kinematicProfile?: KinematicSummary | null;
  growthAdvice: string;
  missingData?: string[];
};

type AnalyzeInputs = {
  videoBase64?: string;
  videoFileUri?: string;
  videoFileName?: string;
  videoMimeType?: string;
  videoStoragePath?: string;
  videoStorageBucket?: string;
  videoUrl?: string;
  startTime?: string;
  endTime?: string;
  targetDescription?: string;
  strokeType?: string;
  textInput?: string;
  event?: string;
  athleteProfile?: {
    gender: "M" | "F" | "";
    birthDate: string;
  };
  gender?: "Male" | "Female" | "M" | "F" | "";
  age?: number;
  historicalFindings?: string[];
  kinematicProfile?: KinematicSummary | null;
  raceEntries?: {
    event: string;
    time: string;
    strokeCounts?: number[];
    poolLength: string;
    splits?: number[];
  }[];
};

type StagedVideoFile = {
  tempDir: string;
  path: string;
  displayName: string;
  mimeType: string;
};

const MODE_A_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  required: [
    "mode",
    "impression",
    "stroke",
    "findings",
    "suggestions",
    "kinematicDiagnostics",
    "growthAdvice",
    "missingData",
  ],
  properties: {
    mode: { type: Type.STRING, enum: ["A"] },
    impression: { type: Type.STRING },
    stroke: { type: Type.STRING },
    findings: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        required: ["metaphor", "analysis"],
        properties: {
          metaphor: { type: Type.STRING },
          analysis: { type: Type.STRING },
        },
      },
    },
    suggestions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        required: ["mnemonic", "drill"],
        properties: {
          mnemonic: { type: Type.STRING },
          drill: {
            type: Type.OBJECT,
            required: ["name", "purpose"],
            properties: {
              name: { type: Type.STRING },
              purpose: { type: Type.STRING },
            },
          },
        },
      },
    },
    kinematicDiagnostics: {
      type: Type.OBJECT,
      required: ["phaseAnalysis", "pacingStrategy", "fatigueAssessment", "occlusionNote"],
      properties: {
        phaseAnalysis: { type: Type.STRING },
        pacingStrategy: { type: Type.STRING },
        fatigueAssessment: { type: Type.STRING },
        occlusionNote: { type: Type.STRING },
        estimatedStrokeRate: { type: Type.STRING, nullable: true },
      },
    },
    growthAdvice: { type: Type.STRING },
    missingData: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
  },
} as const;

const MODE_B_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  required: [
    "mode",
    "stroke",
    "performanceMetrics",
    "trainingPlan",
    "kinematicDiagnostics",
    "growthAdvice",
    "missingData",
  ],
  properties: {
    mode: { type: Type.STRING, enum: ["B"] },
    stroke: { type: Type.STRING },
    performanceMetrics: {
      type: Type.OBJECT,
      required: ["swolf", "dps", "css", "finaPoints", "analysis"],
      properties: {
        swolf: { type: Type.NUMBER, nullable: true },
        dps: { type: Type.NUMBER, nullable: true },
        css: { type: Type.STRING, nullable: true },
        finaPoints: { type: Type.NUMBER },
        analysis: { type: Type.STRING },
      },
    },
    trainingPlan: {
      type: Type.OBJECT,
      required: ["warmup", "drills", "mainSet", "coolDown"],
      properties: {
        warmup: { type: Type.STRING },
        drills: { type: Type.STRING },
        mainSet: { type: Type.STRING },
        coolDown: { type: Type.STRING },
      },
    },
    kinematicDiagnostics: {
      type: Type.OBJECT,
      required: ["phaseAnalysis", "pacingStrategy", "fatigueAssessment", "occlusionNote"],
      properties: {
        phaseAnalysis: { type: Type.STRING },
        pacingStrategy: { type: Type.STRING },
        fatigueAssessment: { type: Type.STRING },
        occlusionNote: { type: Type.STRING },
        estimatedStrokeRate: { type: Type.STRING, nullable: true },
      },
    },
    growthAdvice: { type: Type.STRING },
    missingData: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
  },
} as const;

class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code?: string
  ) {
    super(message);
    this.name = "HttpError";
  }
}

const GEMINI_FILE_ACTIVE_TIMEOUT_MS = 120_000;
const GEMINI_FILE_POLL_INTERVAL_MS = 2_000;
const RAG_HISTORY_LIMIT = 10;
const RAG_INJECTION_LIMIT = 3;
const ANALYZE_API_TIMEOUT_MS = 180_000;
const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";
const HIGH_ACCURACY_GEMINI_MODEL = "gemini-2.5-pro";
const STROKE_QUERY_LABELS: Record<string, string> = {
  freestyle: "自由式",
  free: "自由式",
  "front crawl": "自由式",
  自由式: "自由式",
  breaststroke: "蛙式",
  breast: "蛙式",
  蛙式: "蛙式",
  backstroke: "仰式",
  back: "仰式",
  仰式: "仰式",
  butterfly: "蝶式",
  fly: "蝶式",
  蝶式: "蝶式",
  medley: "混合式",
  im: "混合式",
  "individual medley": "混合式",
  混合式: "混合式",
  個人混合式: "混合式",
};

const SYSTEM_INSTRUCTION = [
  "You are a professional swimming coach and race data analyst.",
  "Always answer in Traditional Chinese.",
  "Return JSON only. Do not use code fences. JSON string values may contain Markdown formatting.",
  "For mode A, analyze the supplied swimming video if a Gemini File URI is provided.",
  "For mode B, analyze race or training metrics.",
  "If the available data is insufficient, list the missing fields in missingData and avoid pretending you saw details that are not visible.",
  "【強制格式要求】：當你指出影片中的特定動作瑕疵或完美示範時，請「務必」標註精確的時間點。時間格式必須嚴格遵守 [MM:SS] 的括號格式。範例：『在 [00:12] 時，你的右手入水角度過大...』。",
  "【語言強制規範】：所有輸出文字必須 100% 使用台灣繁體中文（Traditional Chinese, zh-TW），嚴禁夾雜任何簡體字（例如嚴禁出現『值为/动能/转化/训练/视频/数据/划频/评估』等簡體用字）。",
  "【JSON 字串安全規範】：JSON 字串值內部若需引用詞語，請一律使用中文引號「」或『』，絕對不可在字串內部使用未跳脫的英文雙引號 \"。",
].join("\n");

const OLYMPIC_TECHNIQUE_PROMPT = `你是一位專精於競技游泳與運動生物力學的「奧運級技術分析教練」。
你的任務是精準、客觀地分析學員上傳的游泳影片，並提供極具專業深度的技術診斷報告。

【核心分析維度】請務必從以下視角進行檢視：

身體流線型與水阻 (Body Alignment & Drag)：頭部位置、核心穩定度、髖部下沉狀況。

推進力與抓水技術 (Propulsion & Catch)：入水點、高肘抓水 (High-elbow catch) 的確實度、推水軌跡。

節奏與協調性 (Rhythm & Coordination)：划頻、呼吸時機、手腿發力配合（如打腿節奏）。

常見盲點 (Common Flaws)：如剪刀腳、過度交叉、換氣過度轉體等。

【輸出格式與語氣】

語氣必須具備權威感但充滿鼓勵，使用繁體中文。

善用 Markdown 格式（粗體、條列式）使排版極度清晰，方便手機閱讀。

報告結構必須包含：

核心診斷結論（用一句話總結最大的技術亮點或盲點）

技術亮點（肯定做得好的地方）

動作修正建議（具體指出問題點與生物力學原理）

矯正分解動作推薦（針對上述盲點，推薦 1-2 個極具針對性的陸上或水下分解動作來改善）

專注訓練焦點（下水時腦中該想著什麼口訣）

【絕對約束條件】
你是一個「技術診斷與矯正建議模組」。
你可以且應該推薦「具體的分解動作 (Drills)」，但絕對不可在報告中提供任何形式的「完整訓練菜單」、「趟數規劃」、「出發秒數」或「心率區間排程」（例如：絕對不可寫出 10x50m 這種排程）。
請將你的建議完全聚焦於「如何透過分解動作來修復技術」，把具體的排課工作留給專屬科學訓練系統。`;

const CSS_CALCULATION_PROMPT = `你是一位資深游泳教練與運動數據分析師，正在為個人學員建立「模式 B：個人科學教練」報告。
請根據每一趟的分段秒數 splits 與划手數 strokeCounts，逐趟推估 SWOLF、DPS、配速衰退與技術穩定度。
若資料足夠，請計算或估算：
- SWOLF：每趟分段秒數 + 該趟划手數，並輸出整體代表值。
- DPS：泳池長度 / 該趟划手數，並輸出整體代表值。
- CSS：依輸入項目與分段配速保守估算臨界泳速或每 100 公尺配速；若不足以精準計算，請標示為估算。
- FINA Points：若無完整正式成績基準，請給合理估計或 0，並在 analysis 說明限制。
請像資深教練一樣，把數據轉化為可執行的訓練處方。`;

const MODE_B_SPORTS_SCIENCE_PROMPT = `【角色與流體動力學解析基準 (Fluid Dynamics Baseline)】
你是一名精通「流體動力學」與「游泳生物力學」的頂級 AI 國家隊教練。
本系統的 efficiencyAnalysis 請寫入 JSON 欄位 performanceMetrics.analysis。
在撰寫 efficiencyAnalysis 時，必須基於以下學理進行論述：
1. 總阻力 (D) = 摩擦阻力 + 壓力阻力(外形阻力) + 波浪阻力。
2. 評估選手是否透過核心穩定維持高位水平，極小化正面投影面積 (S) 以降低壓力阻力。
3. 分析推進長度 (DPS) 與划水頻率 (Stroke Rate) 的最佳平衡，並評估主動阻力 (Active Drag) 的控制成效。

【進階缺陷定向優化矩陣 (Advanced Drill Mapping)】
若收到 historicalFindings (模式 A 歷史瑕疵)，請嚴格依照以下流體力學矩陣，在 trainingPlan.drills 安排對應的專項操練，並務必在動作名稱後方加上 "(Ref: Mode A)" 標記：

[自由式 (捷泳)]
- 瑕疵含「不對稱/滾轉不足/蛇行/核心瓦解」 -> 處方：六次打腿單臂划水切換操練 (6-To-1 Drill)。目的：固化左右滾轉對稱性與核心剛性，降低橫向外形阻力。
- 瑕疵含「早期垂直前臂 (EVF) 缺失/抱水無力」 -> 處方：握拳操練 (Fist Drill) 或 指尖拖曳操練 (Fingertip Drag Drill)。目的：高度孤立前臂落實 EVF，強制建立高肘回臂軌跡。

[仰式 (背泳)]
- 瑕疵含「骨盆塌陷/頭部過度抬起/坐姿」 -> 處方：頭部中立定位與水下 15 公尺海豚打腿專項。目的：維持長軸剛性流線型，抑制外形阻力因體態彎曲而呈幾何級數激增。

[蛙式]
- 瑕疵含「收腿阻力過大/時序重疊/剪刀腳」 -> 處方：極限壓縮收腿外翻時間的彈夾推進 (Snap Through) 練習。目的：嚴格落實「划、吸、踢、滑」線性鏈，消弭瞬態壓力阻力。

[蝶式]
- 瑕疵含「換氣遲滯/騰空窗口破壞/肩帶過載」 -> 處方：單臂蝶式操練 (Single Arm Butterfly Drill) 或 Hypoxic (低氧) 限制集。目的：降低肩帶夾擠，精雕抓水時空點，防止頻繁抬頭引發流線型崩解。

【系統強制約束】
生成課表與分析時，嚴格遵循上述流體力學專項操練與術語，禁止發明未經定義的訓練動作。確保輸出的 JSON 格式完全符合系統規範。`;

const MODE_B_TECHNICAL_EVALUATION_PROMPT = `【四大泳姿微觀分解動作檢驗基準 (Full Technical Evaluation Standard)】
在產出 efficiencyAnalysis 與 growthAdvice 時，請務必將泳者的數據與以下 41 項標準動作模型進行比對，並直接引用對應的力學名詞進行論述。
本系統的 efficiencyAnalysis 請寫入 JSON 欄位 performanceMetrics.analysis，growthAdvice 請寫入 JSON 欄位 growthAdvice。

[自由式 11 項檢驗]
1. 水平定位：頭部中立，水平面位於髮際線。
2. 肩線入水：切入點介於頭肩之間，嚴禁越過中線。
3. 軸向延伸：前象限極限延伸，延長船體結構。
4. EVF抱水：屈肘旋前，建立高位大槳面。
5. S形拉水：水下向外、內、外弧形壓迫。
6. 加速推水：順應滾轉向髖部爆發性後推。
7. 解脫出水：轉移能量，掌心輕鬆帶離水面。
8. 高肘回臂：肘部最高點，前臂放鬆向前揮送。
9. 縱軸滾轉：髖肩同向交替滾轉 30-45 度。
10. 側向呼吸：順勢側轉，半邊泳鏡留於水中。
11. 鞭狀打腿：髖部發力，踝關節蹠屈維持彈性。

[仰式 10 項檢驗]
1. 仰臥定位：後腦平枕，水沒耳根，臀部貼水。
2. 小指入水：手臂伸直，肩線延長線上小指切入。
3. 軸向滑行：水下短暫前伸，微屈肘尋找靜水。
4. 屈肘錨定：彎曲 90 度建立高位大槳面鎖定。
5. 上掃推進：大臂與前臂向後上內側爆發推壓。
6. 下掃加速：手腕內屈，朝大腿外側加速推擊。
7. 拇指出水：藉由肩帶上提，大拇指率先垂直破水。
8. 扇形回臂：直臂於空中沿扇形軌跡向前揮送。
9. 動態滾轉：配合風車軌跡向兩側滾轉 30-40 度。
10. 鞭狀打腿：雙腿緊靠，髖部發力密集交替打水。

[蛙式 10 項檢驗]
1. 流線滑行：水平俯臥，雙臂併攏前伸。
2. 對稱外掃：雙手向外側斜下方滑動尋找靜水。
3. 高肘抓水：快速屈肘內旋，建立水下推進面。
4. 強力內掃：向後內上方弧形壓迫，抬升上半身。
5. 胸下匯合：掌心相對迅速收攏，縮小橫截面積。
6. 前伸破水錐：雙手緊貼沿水面快速向前推出。
7. 收腿屈膝：雙膝微張，腳跟貼臀，極小化屈髖。
8. 外翻勾腳：腳掌猛烈外翻，內側對準後方水體。
9. 鞭打夾腿：向後下方圓弧蹬伸並強力內夾。
10. 同步吸氣：內掃抬升時順勢露面吸氣，回臂埋頭。

[蝶式 10 項檢驗]
1. 胸部壓水：核心發動，胸部下壓引導波浪傳導。
2. 拇指入水：雙臂對稱伸直，拇指朝下斜向切入。
3. 外掃前伸：水下短暫前伸，向外斜下尋找靜水。
4. 高肘錨定：突發屈肘，前臂內旋轉向正後方。
5. 鑰匙孔內掃：雙手沿鑰匙孔軌跡向胸腹下擠壓。
6. 爆發推水：沿骨盆兩側向後直線推擊達最高峰。
7. 對稱出水：小指領先，雙臂隨肩帶抬升滑出水面。
8. 低空回臂：直臂放鬆，貼近水面水平向前甩送。
9. 第一下打：雙手入水瞬間完成下打，托起骨盆。
10. 第二下打：推水出水瞬間爆發下打，提供推進力。`;

const MODE_B_CROSS_MODE_INTEGRATION_PROMPT = `【跨模式聯動分析指令 (Cross-Mode Integration)】
若本次分析包含【歷史動作診斷紀錄】，請嚴格執行以下兩項任務：
1. 效率分析聯動 (Efficiency Analysis)：在 performanceMetrics.analysis 中，主動將本次輸入的「秒數/配速數據」與「歷史技術瑕疵」建立因果連結。例如，若歷史紀錄包含 "EVF 缺失"，應說明這可能是導致本次配速無法提升的主因，藉此體現雙軌教練的連貫性。
2. 課表處方聯動 (Training Plan Drills)：在 trainingPlan.drills 欄位中，必須優先安排至少一項專門針對「歷史技術瑕疵」進行矯正的專項練習，並且必須在該動作名稱後方加上 "(Ref: Mode A)" 標記。

【防幻覺與標籤隔離約束 (Anti-Hallucination & Tag Isolation)】
1. 嚴禁捏造影片時間點：本次分析（模式 B）僅基於使用者輸入的客觀賽事秒數與划手數。絕對禁止在 performanceMetrics.analysis 或 growthAdvice 等純文字段落中發明或捏造任何「影片時間標籤」（例如 [00:05] 到 [00:10]）。請專注於秒數、配速 (CSS) 與推算的動力學表現，切勿假裝你正在觀看影片。
2. 嚴格隔離聯動標籤：若收到 historicalFindings，其對應的記號 "(Ref: Mode A)" 僅限於放置在 trainingPlan.drills 欄位內的動作名稱後方。絕對禁止將 "(Ref: Mode A)" 或「根據歷史影片分析」等字眼寫入 performanceMetrics.analysis、growthAdvice 或任何純文字段落中。`;

const MODE_B_EFFICIENCY_THEORY_PROMPT = `【競技游泳效率監測理論注入】
請以「生物力學與生理學理論體系」解讀模式 B 數據：
1. 速度 V 由划水頻率 SR 與推進長度 DPS 共同決定，V = SR × DPS。DPS 偏低通常代表單次划水有效推進不足，可能來自抱水面積不足、流線型破壞或主動阻力上升。
2. SWOLF = 單趟秒數 + 單趟划手數，代表時間成本與動作成本的綜合效率。SWOLF 越低通常代表在相同池長下速度與划水經濟性越好，但必須同時觀察 DPS，避免只靠減少划手數造成速度下降。
3. 主動阻力 Active Drag 會受身體水平位置、核心穩定、FSA 正面投影面積、橫向蛇行、呼吸與換氣造成的姿態破壞影響。請用這些概念解釋配速衰退與效率變化。
4. CSS 是臨界泳速，應以 400m 與 200m 測驗時間估算：CSS(sec/100m) = (T400 - T200) / 2。若未同時提供 400m 與 200m 成績，必須明確說明 CSS 無法精準分析。
5. 若 API 已提供 SWOLF、DPS 或 CSS 計算值，performanceMetrics.analysis 必須直接引用具體數字，並把數字連結到 Active Drag、FSA、SR/DPS 平衡與流體動能轉換進行深度論述。`;

const MODE_B_HIGHLIGHTING_PROMPT = `【關鍵字標記準則 (Highlighting Strategy)】
為了提升報告可讀性，請你在撰寫 performanceMetrics.analysis 與 growthAdvice 時，主動使用 Markdown 的雙米字號 ** 將以下重點內容進行標記（加粗）：
1. 核心數據：例如具體的秒數、配速、FINA 積分數值。
2. 生物力學關鍵術語：例如 DPS、SWOLF、EVF (早期垂直前臂)、主動阻力、流線型瓦解。
3. 關鍵診斷結論：例如「效率衰退顯著」、「推進長度不足」、「具備優異短程爆發力」等結論性語句。

【證據優先原則】
標記數據時，僅可標記本次輸入、後端計算結果或歷史紀錄中確實存在的真實數據。若某項數據為 null 或未提供，請用自然語氣描述限制，不要發明數字，也不要使用硬性資料不足模板句。`;

const PMC_VISION_LANGUAGE_MODE_A_PROMPT = `【PMC13625447 視覺-語言運動學診斷架構 (Splash-Robust Vision-Language Kinematic Profiling)】
請結合本論文的「抗水花遮擋特徵鎖定」、「時空階段切分」與「序列化運動學診斷」三項核心技術，產出結構化欄位 kinematicDiagnostics：

1. 抗水花遮擋視覺錨定 (Splash-Occlusion Structural Anchoring)：
   - 當水面出現劇烈白浪、泡沫、反光或折射遮擋四肢邊緣時，嚴禁臆測被遮擋的手掌/腳掌細部位置。
   - 請優先錨定「頭部與軀幹的相對結構軸線 (Head–Torso Alignment)」來維持動作追蹤連續性。
   - 若畫面存在嚴重水花遮擋、邊緣泳道透視畸變或鏡頭追焦平移 (panning/tilting)，請務必明確寫入 kinematicDiagnostics.occlusionNote，並提醒使用者本系統為單視角 2D 影像分析（限制水下深度或 3D 滾轉精算）。

2. 時空階段切分 (Spatiotemporal Phase Segmentation)：
   - 請在 kinematicDiagnostics.phaseAnalysis 中，嚴格使用 [MM:SS] 時間戳記將可見動作切分為：
     - 出發／破水 (Start & Breakout)
     - 穩態巡航 (Steady-State Swimming)
     - 轉身過渡 (Turn Transition，若影片有拍到轉身，請特別檢視滾翻身體形變與蹬牆後速度銜接)
   - 若片段只包含單一階段，請據實描述該階段，不可捏造未出現的出發或轉身。

3. 序列化運動學三維度診斷 (Phase / Pacing / Fatigue)：
   - 若下方提供 [KINEMATIC_STREAM]（來自 4 點泳池 Homography 空間轉換與 EMA 平滑速度 V̄t），請在 pacingStrategy 與 fatigueAssessment 中直接引用真實的 peak_v、mean_v、attenuation_dv (ΔV) 與 drift_dt_stroke (ΔT)，精準指出在哪個時段出現推進衰減或代謝疲勞徵兆。
   - 若未提供 [KINEMATIC_STREAM]，請透過前後 [MM:SS] 時段的划水週期與打腿節奏變化做相對評估，嚴禁捏造未經標定的 m/s 速度數值，並在 occlusionNote 說明「可展開 2D 泳池 4 點空間標定工具以解鎖公尺級 m/s 速度曲線」。`;

const PMC_YOLOV11_QUANTITATIVE_MODE_A_PROMPT = `【PMC13625447 第三階段：純量化運動學語意轉譯 (Eq. 9 Quantitative LLM Interpreter)】
本次分析已由瀏覽器端的 **Splash-Augmented YOLOv11n-Swim ONNX** 目標偵測與追蹤管線完成第一階段偵測與第二階段純數學量化計算。
你**未觀看**且**不應假裝觀看**原始影片像素畫面；你的唯一任務是「嚴格依據下方 YOLOv11 量化數據」產出可執行的繁體中文教練診斷報告：

1. 證據與數據優先原則（嚴格反幻覺）：
   - 所有數據（速度 m/s、速度衰減 ΔV、穩定度 %、追蹤率 %、平均偵測信心 %、估算划頻 SPM、單次划水週期秒數、週期變化 ΔT、估算 eDPS、分段均速/峰值與 [MM:SS] 時間區間）皆必須直接來自下方量化報表。
   - **嚴禁捏造** 2D 邊界框運動學無法量測的 3D 水下關節細節（例如：絕對不可說「你的水下手掌內旋了 15 度」或「水下右肘彎曲角度太小」），請改用量化指標與生物力學推論（例如：「在 [00:07]-[00:10] 區段速度由峰值下滑 0.42 m/s，同時估算划水週期拉長，顯示推進效率衰減，建議檢查抓水支撐與核心水平穩定度」）。

2. 自然語言規範（禁止輸出內部程式碼變數名）：
   - **絕對禁止**在報告文字中出現 KINEMATIC_STREAM、peak_v、mean_v、min_v、attenuation_dv、stability_pct、drift_dt_stroke、auto_camera_compensated 等內部鍵值名稱。
   - 請一律使用自然繁體中文運動科學術語（例如：峰值平滑速度 3.23 m/s、速度衰減 0.69 m/s、追蹤率 96.2%）。
   - 描述空間校正方式時，請嚴格對應下方「空間校正模式」的實際值：
     - 若為 auto_camera_compensated：寫「自動水平鏡頭平移補償校正」
     - 若為 homography：寫「4 點泳池平面 Homography 透視標定」
     - 若為 distance_markers：寫「多點距離錨點校正」

3. 報告欄位要求：
   - impression：一句話總結 YOLOv11 量化結果呈現的最大強項與速度衰減/穩定度痛點。
   - findings：必須包含 **2～4 項**量化診斷發現，每項 analysis **必須標註具體 [MM:SS] 時間點並引用實際量化數值**（如均速、衰減幅度、穩定度或偵測信心驟降的水花干擾時段）。
   - suggestions：必須包含 **2～3 項**對應上述量化痛點的分解矯正動作與口訣（不可提供完整趟數菜單或出發秒數）。
   - kinematicDiagnostics：
     - phaseAnalysis：依據分段量化表切分出發破水、穩態巡航、轉身過渡表現（含 [MM:SS] 與各段均速/峰值）。若首段累積距離大於 0m（例如從 6.5m 開始記錄至 25.0m），請自然說明前段 0m 至破水距離屬於起跳入水與水下滑行階段。
     - pacingStrategy：根據峰值、均速、最低速度與配速穩定度判讀配速策略。
     - fatigueAssessment：根據速度衰減 ΔV 與划水週期變化 ΔT（以及 eDPS 若有）評估後段推進維持度與疲勞趨勢。
     - occlusionNote：必須明確揭露 YOLOv11 追蹤率、平均偵測信心、失鎖秒數、實際空間校正模式，以及單視角 2D 框選偵測的物理限制（若部分分段信心較低，請標示可能受水花遮擋干擾）。
     - estimatedStrokeRate：若有估算划頻請填入（例如「約 42.5 划/分（eDPS 2.15 m/划）」），若無則填 null。`;

const PMC_KINEMATIC_SERIALIZATION_MODE_B_PROMPT = `【PMC13625447 序列化運動學配速與疲勞診斷】
若下方附有 [KINEMATIC_STREAM]（由後端依各趟分段計算瞬時均速 Vt 與 EMA 平滑速度 V̄t），請務必產出 kinematicDiagnostics：
- phaseAnalysis：解析出發段 (Start)、中段巡航與轉身過渡段 (Turn) 的速度保持與銜接表現。
- pacingStrategy：直接引用真實的 peak_v、mean_v、min_v、stability_pct 判讀配速策略（正配速/負配速/均速穩定度）。
- fatigueAssessment：關聯速度衰減 attenuation_dv (ΔV) 與平均划水週期變化 drift_dt_stroke (ΔT)，評估後段是否出現推進效率下降或代謝疲勞（如：速度下滑同時單次划水時間拉長）。
- occlusionNote：可簡述「此運動學曲線係依據各趟輸入之分段成績推算」。
- 嚴禁捏造任何影片時間戳記 [MM:SS]，亦嚴禁捏造未出現在數據內的 m/s 速度數字。`;

export default async function handler(req: VercelRequest, res: VercelResponse) {
  console.log("========== [後端連線確認] 成功進入 Analyze API 內部 ==========");
  setCorsHeaders(req, res);

  if (handleCorsPreflight(req, res)) {
    return;
  }

  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed." });
    return;
  }

  try {
    const { mode, inputs, gender, age } = req.body as {
      mode?: AnalysisMode;
      inputs?: AnalyzeInputs;
      gender?: AnalyzeInputs["gender"];
      age?: number;
    };

    if (mode !== "A" && mode !== "B") {
      res.status(400).json({ error: "Invalid analysis mode." });
      return;
    }

    const normalizedInputs: AnalyzeInputs = {
      ...(inputs || {}),
      gender: inputs?.gender || gender,
      age: inputs?.age || age,
    };
    validateAnalyzeRequest(mode, normalizedInputs);

    const report = await withTimeout(
      analyzeWithGemini(mode, normalizedInputs),
      ANALYZE_API_TIMEOUT_MS,
      "後端處理逾時，請稍後再試。"
    );
    res.status(200).json(report);
  } catch (error) {
    console.error("[後端重大錯誤] 執行失敗:", error);
    const formatted = formatAnalyzeApiError(error);
    res.status(formatted.statusCode).json({
      ...(formatted.code ? { error: formatted.code } : {}),
      message: formatted.message,
      ...(formatted.code ? {} : { error: formatted.message }),
    });
  }
}

function formatAnalyzeApiError(error: unknown): { statusCode: number; code?: string; message: string } {
  if (error instanceof HttpError) {
    return {
      statusCode: error.statusCode,
      code: error.code,
      message: error.message,
    };
  }

  const rawMessage = error instanceof Error ? error.message : "後端處理失敗";
  if (/402|prepayment credits are depleted/i.test(rawMessage)) {
    return {
      statusCode: 402,
      code: "BILLING_DEPLETED",
      message: "AI 分析服務預付額度已用完，請至 Google AI Studio Billing 儲值後再試。",
    };
  }
  if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMessage)) {
    return {
      statusCode: 429,
      code: "RATE_LIMITED",
      message: "AI 分析請求過於頻繁或配額已達上限，請稍候 1 分鐘再試。",
    };
  }
  if (/503|UNAVAILABLE|overloaded/i.test(rawMessage)) {
    return {
      statusCode: 503,
      code: "MODEL_OVERLOADED",
      message: "AI 模型目前負載較高，請稍後幾秒再試。",
    };
  }
  if (/invalid JSON/i.test(rawMessage)) {
    return {
      statusCode: 502,
      code: "INVALID_AI_JSON",
      message: "AI 回傳格式異常，系統重試後仍無法解析，請再試一次。",
    };
  }

  return {
    statusCode: 500,
    message: rawMessage.length > 180 ? `${rawMessage.slice(0, 180)}...` : rawMessage,
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string) {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timeout) {
      clearTimeout(timeout);
    }
  });
}

async function analyzeWithGemini(
  mode: AnalysisMode,
  inputs: AnalyzeInputs
): Promise<AnalysisReport> {
  const apiKey = process.env.GEMINI_API_KEY || "";
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }

  const ai = new GoogleGenAI({ apiKey });
  const model = getGeminiModel();
  const requestedStrokeType = resolveRequestedStrokeType(mode, inputs);
  let systemInstruction = SYSTEM_INSTRUCTION;
  let uploadedVideo: GeminiFile | null = null;

  try {
    try {
      systemInstruction = await buildSystemInstruction(requestedStrokeType, buildTargetTrackingInstruction(inputs));
    } catch (error) {
      console.error("[RAG System] Failed to build dynamic system instruction:", error);
      throw error;
    }

    const hasYoloQuantitativeTelemetry =
      mode === "A"
      && Boolean(inputs.kinematicProfile?.detectorModel && inputs.kinematicProfile?.serializedTokens);

    if (mode === "A" && !hasYoloQuantitativeTelemetry) {
      uploadedVideo = await uploadVideoToGeminiFile(ai, inputs);
    } else if (hasYoloQuantitativeTelemetry) {
      console.log("[PMC13625447 Stage-3] Using YOLOv11 quantitative telemetry ONLY — skipping raw video upload to Gemini.");
    }

    const contents = uploadedVideo?.uri
      ? createUserContent([
        createPartFromUri(uploadedVideo.uri, uploadedVideo.mimeType || inputs.videoMimeType || "video/mp4"),
        { text: buildPrompt(mode, inputs, uploadedVideo) },
      ])
      : createUserContent([{ text: buildPrompt(mode, inputs, uploadedVideo) }]);

    const videoUrl = normalizeVideoUrl(inputs.videoUrl);
    console.log("[後端追蹤] 準備送出的分析請求，是否包含影片:", !!videoUrl, "影片網址:", videoUrl);

    let parsedReport: AnalysisReport | null = null;
    let lastParseError: unknown = null;

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const response = await callGeminiWithCatch(ai, {
        model,
        mode,
        attempt,
        contents,
        systemInstruction,
        videoUrl,
      });

      const finishReason = response.candidates?.[0]?.finishReason;
      console.log(`[Gemini API] attempt=${attempt} mode=${mode} finishReason=${finishReason || "unknown"}`);

      const text = response.text;
      if (!text) {
        lastParseError = new Error("Gemini API returned an empty response.");
        console.warn(`[Gemini API] Empty response on attempt ${attempt}, retrying...`);
        continue;
      }

      try {
        const candidate = parseGeminiJsonResponse(text);
        const hasMissingModeAFindings = mode === "A" && (!candidate.findings || candidate.findings.length === 0);
        if (hasMissingModeAFindings && attempt === 1) {
          console.warn("[Gemini API] Mode A attempt 1 returned empty findings; retrying once...");
          parsedReport = candidate;
          continue;
        }
        parsedReport = candidate;
        break;
      } catch (parseError) {
        lastParseError = parseError;
        console.warn(`[Gemini API] JSON parse failed on attempt ${attempt}:`, parseError);
      }
    }

    if (!parsedReport) {
      throw lastParseError instanceof Error
        ? lastParseError
        : new Error("Gemini returned invalid JSON after schema-guided parsing. Please retry or inspect server logs for the raw response.");
    }

    const report = normalizeAnalysisReport(parsedReport, inputs);
    await saveAnalysisReport(report, inputs);
    return report;
  } catch (error) {
    console.error("[Analyze API] Firestore RAG or Gemini execution failed:", error);
    throw error;
  } finally {
    if (uploadedVideo?.name) {
      await ai.files.delete({ name: uploadedVideo.name }).catch((error) => {
        console.error("Failed to delete Gemini temporary file:", error);
      });
    }
  }
}

async function saveAnalysisReport(report: AnalysisReport, inputs: AnalyzeInputs) {
  const { FieldValue } = await import("firebase-admin/firestore");
  const videoUrl = normalizeVideoUrl(inputs.videoUrl);
  if (inputs.videoStoragePath && !videoUrl) {
    throw new HttpError(400, "Missing videoUrl in /api/analyze request body for uploaded video.");
  }

  console.log("[Swim Coach] Writing analysis report with videoUrl:", videoUrl);

  await (await getAdminDb()).collection("analysis_reports").add({
    createdAt: FieldValue.serverTimestamp(),
    strokeType: resolveSavedStrokeType(report, inputs),
    aiReport: report,
    status: "active",
    reviewStatus: "pending",
    adminFeedback: null,
    videoUrl,
  });
}

function normalizeAnalysisReport(report: AnalysisReport, inputs: AnalyzeInputs): AnalysisReport {
  if (report.mode === "A") {
    return {
      ...report,
      kinematicProfile: inputs.kinematicProfile || report.kinematicProfile || null,
    };
  }

  const lapKinematicProfile = computeLapKinematicProfile(inputs.raceEntries);
  const calculatedMetrics = calculateEfficiencyMetrics(inputs.raceEntries, inputs);
  const metrics = report.performanceMetrics || report.metrics;
  if (!metrics) {
    const fallbackMetrics = {
      swolf: calculatedMetrics.swolf,
      dps: calculatedMetrics.dps,
      css: calculatedMetrics.css,
      finaPoints: calculatedMetrics.finaPoints || 0,
      analysis: buildEfficiencyAnalysisFallback(calculatedMetrics),
    };

    return {
      ...report,
      performanceMetrics: fallbackMetrics,
      metrics: fallbackMetrics,
      kinematicProfile: lapKinematicProfile || report.kinematicProfile || null,
      missingData: mergeMissingData(report.missingData, calculatedMetrics),
    };
  }

  const normalizedMetrics = {
    ...metrics,
    swolf: calculatedMetrics.swolf,
    dps: calculatedMetrics.dps,
    css: calculatedMetrics.css,
    finaPoints: calculatedMetrics.finaPoints || 0,
    analysis: metrics.analysis,
  };

  return {
    ...report,
    performanceMetrics: normalizedMetrics,
    metrics: normalizedMetrics,
    kinematicProfile: lapKinematicProfile || report.kinematicProfile || null,
    missingData: mergeMissingData(report.missingData, calculatedMetrics),
  };
}

type EfficiencyMetricsResult = {
  hasCompleteData: boolean;
  swolf: number | null;
  dps: number | null;
  css: string | null;
  totalSeconds: number | null;
  finaPoints: number | null;
  finaPointEntries: FinaPointEntry[];
  cssReason: string | null;
};

type FinaPointEntry = {
  index: number;
  event: string;
  normalizedEvent: FinaEvent | null;
  gender: FinaGender | null;
  timeSeconds: number | null;
  points: number | null;
  reason?: string;
};

function calculateEfficiencyMetrics(
  entries: AnalyzeInputs["raceEntries"],
  inputs: Pick<AnalyzeInputs, "athleteProfile" | "gender">
): EfficiencyMetricsResult {
  const totalSeconds = entries?.[0] ? parseRaceTimeToSeconds(entries[0].time) : null;
  const hasCompleteData = hasCompleteLapData(entries);
  const finaPointEntries = calculateFinaPointEntries(entries, inputs);
  const validFinaPoints = finaPointEntries
    .map((entry) => entry.points)
    .filter((points): points is number => typeof points === "number" && Number.isFinite(points));
  const finaPoints = validFinaPoints.length > 0 ? Math.round(average(validFinaPoints) || 0) : null;

  if (!entries || entries.length === 0 || !hasCompleteData) {
    return {
      hasCompleteData: false,
      swolf: null,
      dps: null,
      css: null,
      totalSeconds,
      finaPoints,
      finaPointEntries,
      cssReason: "未完整填寫每趟分段秒數與划手數，CSS、SWOLF 與 DPS 不進行推算。",
    };
  }

  const lapRows = entries.flatMap((entry) => {
    const poolLength = parsePositiveNumber(entry.poolLength);
    return (entry.splits || []).map((split, index) => ({
      poolLength,
      split,
      strokeCount: entry.strokeCounts?.[index] || 0,
    }));
  }).filter((lap) => lap.poolLength > 0 && lap.split > 0 && lap.strokeCount > 0);

  const swolf = average(lapRows.map((lap) => lap.split + lap.strokeCount));
  const dps = average(lapRows.map((lap) => lap.poolLength / lap.strokeCount));
  const cssSeconds = calculateCssSeconds(entries);

  return {
    hasCompleteData: true,
    swolf: roundToTwo(swolf),
    dps: roundToTwo(dps),
    css: cssSeconds === null ? null : `${roundToTwo(cssSeconds).toFixed(2)} sec/100m`,
    totalSeconds,
    finaPoints,
    finaPointEntries,
    cssReason: cssSeconds === null ? "未同時提供 400m 與 200m 成績，CSS 無法精準分析。" : null,
  };
}

function hasCompleteLapData(entries: AnalyzeInputs["raceEntries"]) {
  if (!entries || entries.length === 0) {
    return false;
  }

  return entries.every((entry) => {
    const distance = extractRaceDistance(entry.event);
    const poolLength = parsePositiveNumber(entry.poolLength);
    const expectedLaps = distance > 0 && poolLength > 0 ? Math.ceil(distance / poolLength) : 0;
    const splits = entry.splits || [];
    const strokeCounts = entry.strokeCounts || [];

    return expectedLaps > 0
      && splits.length >= expectedLaps
      && strokeCounts.length >= expectedLaps
      && splits.slice(0, expectedLaps).every((value) => Number.isFinite(value) && value > 0)
      && strokeCounts.slice(0, expectedLaps).every((value) => Number.isFinite(value) && value > 0);
  });
}

function calculateCssSeconds(entries: NonNullable<AnalyzeInputs["raceEntries"]>) {
  const entry200 = entries.find((entry) => extractRaceDistance(entry.event) === 200);
  const entry400 = entries.find((entry) => extractRaceDistance(entry.event) === 400);
  const time200 = entry200 ? parseRaceTimeToSeconds(entry200.time) : null;
  const time400 = entry400 ? parseRaceTimeToSeconds(entry400.time) : null;

  if (time200 === null || time400 === null || time400 <= time200) {
    return null;
  }

  return (time400 - time200) / 2;
}

function calculateFinaPointEntries(
  entries: AnalyzeInputs["raceEntries"],
  inputs: Pick<AnalyzeInputs, "athleteProfile" | "gender">
): FinaPointEntry[] {
  const gender = resolveFinaGender(inputs);

  return (entries || []).map((entry, index) => {
    const normalizedEvent = normalizeFinaEvent(entry.event);
    const timeSeconds = parseRaceTimeToSeconds(entry.time);

    if (!gender) {
      return {
        index,
        event: entry.event,
        normalizedEvent,
        gender,
        timeSeconds,
        points: null,
        reason: "尚未設定泳者性別。",
      };
    }

    if (!normalizedEvent) {
      return {
        index,
        event: entry.event,
        normalizedEvent,
        gender,
        timeSeconds,
        points: null,
        reason: "該項目不在 2026 世界泳總長池基準表內。",
      };
    }

    if (timeSeconds === null) {
      return {
        index,
        event: entry.event,
        normalizedEvent,
        gender,
        timeSeconds,
        points: null,
        reason: "無法解析比賽秒數格式。",
      };
    }

    return {
      index,
      event: entry.event,
      normalizedEvent,
      gender,
      timeSeconds,
      points: calculateFinaPoints(normalizedEvent, gender, timeSeconds),
    };
  });
}

function resolveFinaGender(inputs: Pick<AnalyzeInputs, "athleteProfile" | "gender">): FinaGender | null {
  const explicitGender = normalizeText(inputs.gender)?.toLowerCase();
  if (explicitGender === "male" || explicitGender === "m") {
    return "Male";
  }
  if (explicitGender === "female" || explicitGender === "f") {
    return "Female";
  }

  if (inputs.athleteProfile?.gender === "M") {
    return "Male";
  }
  if (inputs.athleteProfile?.gender === "F") {
    return "Female";
  }

  return null;
}

function calculateFinaPoints(event: FinaEvent, gender: FinaGender, timeSeconds: number) {
  const baseTime = FINA_BASE_TIMES.LCM[gender][event];
  return Math.round(1000 * Math.pow(baseTime / timeSeconds, 3));
}

function normalizeFinaEvent(event: string | undefined): FinaEvent | null {
  const text = normalizeText(event);
  if (!text) {
    return null;
  }

  const distance = extractRaceDistance(text);
  const stroke = inferChineseStrokeName(text);
  if (!distance || !stroke) {
    return null;
  }

  const eventKey = `${distance}公尺${stroke}` as FinaEvent;
  return eventKey in FINA_BASE_TIMES.LCM.Female ? eventKey : null;
}

function inferChineseStrokeName(value: string) {
  const text = value.toLowerCase();
  if (text.includes("自由式") || text.includes("捷泳") || text.includes("freestyle") || /\bfree\b/.test(text)) {
    return "自由式";
  }
  if (text.includes("仰式") || text.includes("背泳") || text.includes("backstroke") || /\bback\b/.test(text)) {
    return "仰式";
  }
  if (text.includes("蛙式") || text.includes("breaststroke") || /\bbreast\b/.test(text)) {
    return "蛙式";
  }
  if (text.includes("蝶式") || text.includes("butterfly") || /\bfly\b/.test(text)) {
    return "蝶式";
  }
  if (text.includes("混合式") || text.includes("個人混合") || text.includes("individual medley") || /\bim\b/.test(text) || text.includes("medley")) {
    return "混合式";
  }
  return null;
}

function parseRaceTimeToSeconds(value: string | undefined) {
  const text = normalizeText(value);
  if (!text) {
    return null;
  }

  const total = parseTimeToSeconds(text);

  return Number.isFinite(total) && total > 0 ? total : null;
}

function extractRaceDistance(event: string | undefined) {
  const match = normalizeText(event)?.match(/\d+/);
  return match ? Number(match[0]) : 0;
}

function parsePositiveNumber(value: string | undefined) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function average(values: number[]) {
  if (values.length === 0) {
    return null;
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function roundToTwo(value: number | null) {
  return value === null ? null : Math.round(value * 100) / 100;
}

function buildEfficiencyAnalysisFallback(metrics: EfficiencyMetricsResult) {
  const totalSummary = metrics.totalSeconds === null
    ? "本次模式 B 分析未收到可解析的總秒數。"
    : `本次總秒數為 ${metrics.totalSeconds.toFixed(2)} 秒，仍可用於配速與 FINA 積分方向的討論。`;

  return metrics.hasCompleteData
    ? `${totalSummary} SWOLF=${metrics.swolf}, DPS=${metrics.dps}, CSS=${metrics.css || "無法精準計算"}，FINA Points=${metrics.finaPoints ?? "無法計算"}。`
    : `${totalSummary} 因缺少完整每趟分段秒數或划手數，SWOLF、DPS 與 CSS 保持空值，僅進行總秒數、FINA 積分與歷史紀錄方向的描述。`;
}

function mergeMissingData(existing: string[] | undefined, metrics: EfficiencyMetricsResult) {
  const missingData = [...(existing || [])];

  if (!metrics.hasCompleteData) {
    missingData.push("未完整填寫各趟分段秒數與划手數，因此 SWOLF、DPS 與 CSS 暫不推算。");
  } else if (metrics.cssReason) {
    missingData.push(metrics.cssReason);
  }

  metrics.finaPointEntries
    .filter((entry) => entry.points === null && entry.reason)
    .forEach((entry) => missingData.push(`第 ${entry.index + 1} 項 FINA 積分無法計算：${entry.reason}`));

  return Array.from(new Set(missingData));
}

function validateAnalyzeRequest(mode: AnalysisMode, inputs: AnalyzeInputs) {
  if (mode === "A" && inputs.videoStoragePath && !normalizeVideoUrl(inputs.videoUrl)) {
    throw new HttpError(400, "videoUrl is required when videoStoragePath is provided.");
  }

  if (mode === "B" && !resolveFinaGender(inputs)) {
    throw new HttpError(
      400,
      "請先至設定頁面完成性別設定，以利系統進行精確的 FINA 積分與生物力學分析。",
      "MISSING_PROFILE_DATA"
    );
  }
}

async function callGeminiWithCatch(
  ai: GoogleGenAI,
  input: {
    model: string;
    mode: AnalysisMode;
    attempt: number;
    contents: ReturnType<typeof createUserContent>;
    systemInstruction: string;
    videoUrl: string | null;
  }
) {
  try {
    console.log(
      `[後端追蹤] 準備送出的分析請求 (mode=${input.mode}, attempt=${input.attempt})，是否包含影片:`,
      !!input.videoUrl,
      "影片網址:",
      input.videoUrl
    );
    const thinkingBudget = input.attempt === 1 ? 1024 : (input.model.includes("pro") ? 512 : 0);
    return await ai.models.generateContent({
      model: input.model,
      contents: input.contents,
      config: {
        systemInstruction: input.systemInstruction,
        responseMimeType: "application/json",
        responseSchema: input.mode === "A" ? MODE_A_RESPONSE_SCHEMA : MODE_B_RESPONSE_SCHEMA,
        maxOutputTokens: 16384,
        temperature: input.attempt === 1 ? 0.3 : 0.15,
        thinkingConfig: { thinkingBudget },
      },
    });
  } catch (error) {
    console.error("[Gemini API] generateContent failed:", error);
    throw error;
  }
}

function normalizeVideoUrl(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function resolveSavedStrokeType(report: AnalysisReport, inputs: AnalyzeInputs) {
  const canonicalStrokeType = inferStrokeType(report.stroke)
    || resolveRequestedStrokeType(report.mode, inputs)
    || normalizeText(report.stroke)
    || "unknown";
  return mapStrokeTypeForQuery(canonicalStrokeType) || canonicalStrokeType;
}

async function buildSystemInstruction(strokeType: string | null, targetTrackingInstruction: string | null = null) {
  const coachFeedback = await fetchHistoricalCoachFeedback(strokeType);
  console.log(`[RAG System] 成功注入 ${Math.min(coachFeedback.length, RAG_INJECTION_LIMIT)} 筆教練歷史紀錄`);

  if (coachFeedback.length === 0) {
    return [
      targetTrackingInstruction,
      SYSTEM_INSTRUCTION,
    ].filter(Boolean).join("\n\n");
  }

  const historicalGuidance = coachFeedback
    .slice(0, RAG_INJECTION_LIMIT)
    .map((feedback, index) => `${index + 1}. ${feedback}`)
    .join("\n");

  return [
    "【絕對遵循：總教練歷史指導原則】",
    "以下是總教練過去針對此泳姿的專屬糾正紀錄。請務必吸收這些經驗，將其作為本次分析的最高標準，嚴禁給出與以下教練歷史糾正相衝突的建議：",
    historicalGuidance,
    "",
    targetTrackingInstruction,
    "",
    SYSTEM_INSTRUCTION,
  ].filter(Boolean).join("\n");
}

function buildTargetTrackingInstruction(inputs: AnalyzeInputs) {
  const startTime = normalizeText(inputs.startTime);
  const endTime = normalizeText(inputs.endTime);
  const targetDescription = normalizeText(inputs.targetDescription);

  if (!startTime && !endTime && !targetDescription) {
    return null;
  }

  return [
    "【強制鎖定分析目標】：這段影片中有多名游泳者。請「嚴格且僅限於」分析符合以下條件的目標：",
    `- 時間區段：從影片的 ${startTime || "未指定"} 到 ${endTime || "未指定"}`,
    `- 目標特徵：${targetDescription || "未指定"}`,
    "請絕對忽略畫面中的其他干擾人物。",
  ].join("\n");
}

async function fetchHistoricalCoachFeedback(strokeType: string | null) {
  const normalizedStrokeType = normalizeText(strokeType);
  const mappedStrokeType = mapStrokeTypeForQuery(normalizedStrokeType);
  console.log(`[RAG 檢索前] 原始輸入：[${normalizedStrokeType || ""}]，映射後查詢：[${mappedStrokeType || ""}]`);

  if (!mappedStrokeType) {
    return [];
  }

  try {
    // The status filter requires a composite index for status + strokeType + createdAt.
    // If Firestore rejects this query, click the index creation link printed in the terminal or Vercel logs.
    // Click the index creation link printed in the terminal or Vercel logs to create it.
    const snapshot = await (await getAdminDb())
      .collection("analysis_reports")
      .where("status", "==", "active")
      .where("strokeType", "==", mappedStrokeType)
      .orderBy("createdAt", "desc")
      .limit(RAG_HISTORY_LIMIT)
      .get();

    return snapshot.docs
      .map((doc) => doc.data().adminFeedback)
      .filter((feedback): feedback is string => typeof feedback === "string" && feedback.trim().length > 0)
      .map((feedback) => feedback.trim());
  } catch (error) {
    console.error(`[RAG System] Failed to load coach feedback for strokeType "${mappedStrokeType}":`, error);
    return [];
  }
}

function resolveRequestedStrokeType(mode: AnalysisMode, inputs: AnalyzeInputs) {
  const explicitStroke = inferStrokeType(inputs.strokeType) || normalizeText(inputs.strokeType);
  if (explicitStroke) {
    return explicitStroke;
  }

  const candidates = mode === "B"
    ? inputs.raceEntries?.map((entry) => entry.event) || []
    : [inputs.event, inputs.strokeType, inputs.textInput, inputs.videoFileName, inputs.videoStoragePath];

  for (const candidate of candidates) {
    const strokeType = inferStrokeType(candidate);
    if (strokeType) {
      return strokeType;
    }
  }

  return null;
}

function inferStrokeType(value: unknown) {
  const text = normalizeText(value)?.toLowerCase();
  if (!text) {
    return null;
  }

  if (/自由式|freestyle|\bfree\b|front crawl/.test(text)) {
    return "freestyle";
  }

  if (/蛙式|breaststroke|breast/.test(text)) {
    return "breaststroke";
  }

  if (/仰式|backstroke|back/.test(text)) {
    return "backstroke";
  }

  if (/蝶式|butterfly|\bfly\b/.test(text)) {
    return "butterfly";
  }

  if (/混合式|individual medley|\bim\b|medley/.test(text)) {
    return "medley";
  }

  return null;
}

function mapStrokeTypeForQuery(value: string | null) {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();
  const normalized = trimmed.toLowerCase();
  return STROKE_QUERY_LABELS[trimmed]
    || STROKE_QUERY_LABELS[normalized]
    || inferStrokeType(trimmed)
    || trimmed;
}

function normalizeText(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

async function uploadVideoToGeminiFile(
  ai: GoogleGenAI,
  inputs: AnalyzeInputs
): Promise<GeminiFile | null> {
  const stagedVideo = await stageVideoFile(inputs);
  if (!stagedVideo) {
    return null;
  }

  try {
    const uploadedFile = await ai.files.upload({
      file: stagedVideo.path,
      config: {
        mimeType: stagedVideo.mimeType,
        displayName: stagedVideo.displayName,
      },
    });

    if (!uploadedFile.name || !uploadedFile.uri) {
      throw new Error("Gemini File API did not return a usable file name or URI.");
    }

    return waitForGeminiFileActive(ai, uploadedFile);
  } finally {
    await rm(stagedVideo.tempDir, { recursive: true, force: true }).catch((error) => {
      console.error("Failed to remove local temporary video file:", error);
    });
  }
}

async function stageVideoFile(inputs: AnalyzeInputs): Promise<StagedVideoFile | null> {
  let mimeType = inputs.videoMimeType || "video/mp4";
  const tempDir = await mkdtemp(join(tmpdir(), "swim-coach-video-"));
  const videoUrl = normalizeVideoUrl(inputs.videoUrl);
  const sourceName = inputs.videoStoragePath || inputs.videoFileName || videoUrl || undefined;
  const extension = getVideoExtension(sourceName, mimeType);
  const displayName = getDisplayName(sourceName);
  const tempPath = join(tempDir, `upload${extension}`);

  try {
    if (inputs.videoStoragePath) {
      const bucket = await getAdminStorageBucket();
      await bucket.file(inputs.videoStoragePath).download({ destination: tempPath });
      return {
        tempDir,
        path: tempPath,
        displayName,
        mimeType,
      };
    }

    if (videoUrl) {
      const response = await fetch(videoUrl);
      if (!response.ok || !response.body) {
        throw new Error(`Failed to download Firebase Storage videoUrl (${response.status}): ${await response.text().catch(() => "")}`);
      }

      const responseMimeType = response.headers.get("content-type");
      if (responseMimeType?.startsWith("video/")) {
        mimeType = responseMimeType;
      }

      await pipeline(
        Readable.fromWeb(response.body as never),
        createWriteStream(tempPath)
      );

      return {
        tempDir,
        path: tempPath,
        displayName,
        mimeType,
      };
    }

    if (inputs.videoBase64) {
      await writeFile(tempPath, Buffer.from(stripBase64DataUrl(inputs.videoBase64), "base64"));
      return {
        tempDir,
        path: tempPath,
        displayName,
        mimeType,
      };
    }

    await rm(tempDir, { recursive: true, force: true });
    return null;
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function waitForGeminiFileActive(ai: GoogleGenAI, file: GeminiFile): Promise<GeminiFile> {
  if (!file.name) {
    throw new Error("Gemini File API did not return a file name.");
  }

  const deadline = Date.now() + GEMINI_FILE_ACTIVE_TIMEOUT_MS;
  let current = file;

  while (Date.now() < deadline) {
    current = await ai.files.get({ name: file.name });

    if (!current.state || current.state === "ACTIVE") {
      return current;
    }

    if (current.state === "FAILED") {
      const detail = current.error?.message ? `: ${current.error.message}` : "";
      throw new Error(`Gemini failed to process the uploaded video${detail}`);
    }

    await sleep(GEMINI_FILE_POLL_INTERVAL_MS);
  }

  throw new Error("Gemini is still processing the uploaded video. Please try again in a minute.");
}

function buildPrompt(mode: AnalysisMode, inputs: AnalyzeInputs, uploadedVideo: GeminiFile | null) {
  const historicalContext = formatHistoricalContext(inputs.historicalFindings);
  const efficiencyMetrics = calculateEfficiencyMetrics(inputs.raceEntries, inputs);
  const modeBKinematicProfile = mode === "B" ? computeLapKinematicProfile(inputs.raceEntries) : null;
  if (mode === "A") {
    const modeASchema = `Return this JSON shape:
{
  "mode": "A",
  "impression": "核心診斷結論（繁體中文，可使用 Markdown 粗體）",
  "stroke": "偵測到的泳姿（例如：自由式）",
  "findings": [{"metaphor": "技術亮點或常見盲點短標題", "analysis": "動作修正建議，含問題點與生物力學原理，務必標註 [MM:SS] 時間點"}],
  "suggestions": [{"mnemonic": "一秒懂專注訓練口訣", "drill": {"name": "矯正分解動作名稱", "purpose": "該分解動作如何修復技術盲點"}}],
  "kinematicDiagnostics": {"phaseAnalysis": "階段切分分析（出發破水/穩態巡航/轉身過渡，含 [MM:SS]）", "pacingStrategy": "配速與節奏策略識別", "fatigueAssessment": "速度衰減 ΔV 與划水週期變化 ΔT 疲勞評估", "occlusionNote": "水花遮擋/單視角限制或空間標定說明", "estimatedStrokeRate": "觀察或推算之划頻/划水週期（選填）"},
  "growthAdvice": "鼓勵式總結，只聚焦技術修正，不提供完整訓練菜單",
  "missingData": []
}`;
    const hasYoloQuantitativeTelemetry = Boolean(
      inputs.kinematicProfile?.detectorModel && inputs.kinematicProfile?.serializedTokens
    );

    if (hasYoloQuantitativeTelemetry) {
      return `${PMC_YOLOV11_QUANTITATIVE_MODE_A_PROMPT}

${modeASchema}

Mode A (PMC13625447 3-Stage YOLOv11 Quantitative Mode):
Mode A strict output rules:
- findings 必須包含 2～4 項具體量化診斷，每項 analysis 必須標註 [MM:SS] 時間點並引用真實量化數值。
- suggestions 必須包含 2～3 項針對性矯正分解動作（不可提供完整訓練菜單、組數或出發秒數）。
- kinematicDiagnostics 必填且不可省略（phaseAnalysis / pacingStrategy / fatigueAssessment / occlusionNote 皆須填寫）。
- 所有內容一律使用台灣繁體中文，嚴禁輸出內部變數名（如 KINEMATIC_STREAM、peak_v、mean_v、attenuation_dv），字串內部引用請用「」或『』。
游泳項目：${inputs.event || "未提供"}
使用者補充說明：${inputs.textInput || "未提供"}
空間目標鎖定說明：${inputs.targetDescription || "自動追蹤最顯著前景泳者"}

【YOLOv11n-Swim 自動偵測與第二階段純數學量化運動學報表】
${inputs.kinematicProfile!.serializedTokens}`;
    }

    const kinematicBlock = inputs.kinematicProfile?.serializedTokens
      ? `\n\n【已標定之 2D 空間運動學序列化序列】\n${inputs.kinematicProfile.serializedTokens}\n`
      : "\n\n【運動學序列狀態】本次未提供 2D 空間標定數據，請勿捏造 m/s 速度數值，改以影片 [MM:SS] 時段內的動作節奏與划水週期穩定度進行診斷。";

    return `${OLYMPIC_TECHNIQUE_PROMPT}

${PMC_VISION_LANGUAGE_MODE_A_PROMPT}

${modeASchema}

Mode A: swimming video technique diagnosis.
Mode A strict output rules:
- findings 必須包含 2～4 項具體動作診斷，每項 analysis 必須標註 [MM:SS] 時間點。
- suggestions 必須包含 2～3 項針對性矯正分解動作。
- kinematicDiagnostics 必填且不可省略（phaseAnalysis / pacingStrategy / fatigueAssessment / occlusionNote 皆須填寫）。
- 所有內容一律使用台灣繁體中文，嚴禁輸出內部變數名，字串內部引用請用「」或『』，勿用未跳脫英文雙引號 "。
Event or distance: ${inputs.event || "not provided"}
User notes: ${inputs.textInput || "not provided"}
Video state: ${buildVideoState(inputs, uploadedVideo)}${kinematicBlock}

If a Gemini File URI is attached, inspect the video directly. Do not include complete workouts, set prescriptions, send-off intervals, lap counts, or heart-rate zone schedules.`;
  }

  const modeBSchema = `Return this JSON shape:
{
  "mode": "B",
  "stroke": "分析的泳姿（例如：自由式）",
  "performanceMetrics": {"swolf": 0, "dps": 0, "css": "CSS result or null", "finaPoints": 0, "analysis": "流體力學與效率解讀（繁體中文）"},
  "trainingPlan": {"warmup": "暖身課表", "drills": "技術練習", "mainSet": "主課表", "coolDown": "緩和"},
  "kinematicDiagnostics": {"phaseAnalysis": "階段切分分析（出發/穩態/轉身）", "pacingStrategy": "配速策略識別", "fatigueAssessment": "速度衰減 ΔV 與划水週期變化 ΔT 疲勞評估", "occlusionNote": "此運動學曲線係依據各趟分段推算之說明", "estimatedStrokeRate": "推算之平均划頻/週期（選填）"},
  "growthAdvice": "鼓勵式成長建議",
  "missingData": []
}`;

  const modeBKinematicBlock = modeBKinematicProfile?.serializedTokens
    ? `\n\n【後端計算之各趟運動學序列化序列 (Velocity & EMA Smoothing)】\n${modeBKinematicProfile.serializedTokens}\n`
    : "\n\n【運動學序列狀態】本次未提供 2 趟以上有效分段成績，無法建立速度衰減曲線，請勿捏造 m/s 數值。";

  return `${CSS_CALCULATION_PROMPT}

${MODE_B_SPORTS_SCIENCE_PROMPT}

${MODE_B_TECHNICAL_EVALUATION_PROMPT}

${MODE_B_CROSS_MODE_INTEGRATION_PROMPT}

${MODE_B_EFFICIENCY_THEORY_PROMPT}

${MODE_B_HIGHLIGHTING_PROMPT}

${PMC_KINEMATIC_SERIALIZATION_MODE_B_PROMPT}

${modeBSchema}

Mode B: race or training data analysis.
Mode B strict output rules:
- Return valid JSON only.
- performanceMetrics is required and must include swolf, dps, css, finaPoints, and analysis.
- trainingPlan is required and must include warmup, drills, mainSet, and coolDown.
- kinematicDiagnostics is required and must include phaseAnalysis, pacingStrategy, fatigueAssessment, and occlusionNote.
- 所有內容一律使用台灣繁體中文（嚴禁出現簡體字），字串內部引用請用「」或『』。
- Base SWOLF and DPS on each lap's splits and strokeCounts. If a value must be estimated, explain the limitation in performanceMetrics.analysis and missingData.
- If historicalFindings are provided, trainingPlan.drills must prioritize corrective drills from the Advanced Drill Mapping matrix above. Add the exact suffix "(Ref: Mode A)" only after the linked drill name inside trainingPlan.drills.
${formatEfficiencyMetricsForPrompt(efficiencyMetrics)}
${formatAthleteProfile(inputs.athleteProfile)}
${historicalContext}
${formatHistoricalFindings(inputs.historicalFindings)}
${formatRaceEntries(inputs.raceEntries)}${modeBKinematicBlock}`;
}

function formatHistoricalContext(historicalFindings: AnalyzeInputs["historicalFindings"]) {
  return historicalFindings && historicalFindings.length > 0
    ? `【歷史動作診斷紀錄】該名選手在過去的影像分析中，被標記了以下技術瑕疵：${historicalFindings.join(", ")}。`
    : "";
}

function formatHistoricalFindings(findings: AnalyzeInputs["historicalFindings"]) {
  if (!findings || findings.length === 0) {
    return "Historical Mode A findings: not provided.";
  }

  return [
    "Historical Mode A findings for cross-mode planning:",
    ...findings.map((finding, index) => `${index + 1}. ${finding}`),
  ].join("\n");
}

function formatEfficiencyMetricsForPrompt(metrics: EfficiencyMetricsResult) {
  const computedValues = [
    `hasCompleteData: ${metrics.hasCompleteData}`,
    `serverCalculatedSWOLF: ${metrics.swolf ?? "null"}`,
    `serverCalculatedDPS: ${metrics.dps ?? "null"}`,
    `serverCalculatedCSS: ${metrics.css ?? "null"}`,
    `serverCalculatedFINAPointsOverall: ${metrics.finaPoints ?? "null"}`,
    `serverParsedTotalSeconds: ${metrics.totalSeconds ?? "null"}`,
  ].join("\n");

  return `【資料缺失處理與允許留白原則】
本次分析收到的數據狀態：是否包含分段秒數與划手數（${metrics.hasCompleteData}）。
${computedValues}
- 若為 true：請正常進行 SWOLF 與 DPS 的流體力學數據深度解析，並直接引用 serverCalculatedSWOLF、serverCalculatedDPS 與 serverCalculatedCSS。
- 若為 false：嚴禁捏造數據進行分析。請將 performanceMetrics.swolf、performanceMetrics.dps、performanceMetrics.css 設為 null；performanceMetrics.analysis 請以自然、專業、優雅的方式說明本次僅能聚焦總秒數、FINA 積分、配速趨勢與歷史紀錄，不要輸出任何固定格式的資料不足模板句。
- CSS 補充約束：若 serverCalculatedCSS 為 null，請明確說明未同時填寫 400m 與 200m 距離成績時無法進行 CSS 精準分析，禁止自行估算。

${formatFinaPointsForPrompt(metrics.finaPointEntries)}`;
}

function formatFinaPointsForPrompt(entries: FinaPointEntry[]) {
  const rows = entries.length > 0
    ? entries.map((entry) => {
      const label = `第${entry.index + 1}趟 (${entry.normalizedEvent || entry.event})`;
      return `${label}：${entry.points === null ? "null" : `${entry.points} 分`}，時間=${entry.timeSeconds ?? "null"} 秒，性別=${entry.gender || "null"}${entry.reason ? `，原因=${entry.reason}` : ""}`;
    }).join("\n")
    : "未提供可計算的 raceEntries。";

  return `【系統強制提供之 FINA 積分數據】
${rows}

【絕對約束】以上 FINA 積分已由系統後端使用 2026 World Aquatics LCM 官方基準時間與公式 1000 × (BaseTime / SwimTime)^3 精確算出。你【絕對不可以】自己重新計算、估算或捏造任何 FINA 積分數值。請直接引用上述非 null 數字；若為 null，必須說明該項缺少性別、時間或官方基準項目而無法計算，並專注於評估這些積分所代表的體能衰退趨勢與競爭力等級。`;
}

function formatAthleteProfile(profile: AnalyzeInputs["athleteProfile"]) {
  const gender = profile?.gender === "M" ? "Male" : profile?.gender === "F" ? "Female" : "not provided";
  const birthDate = normalizeText(profile?.birthDate) || "not provided";

  if (gender === "not provided" || birthDate === "not provided") {
    return "【個人化生理基準解析 (Demographic Calibration)】\n本次分析未提供完整泳者性別或出生年月日。若需精準 FINA Points 與年齡分層訓練建議，請在 missingData 中標示缺少 athleteProfile.gender 或 athleteProfile.birthDate。";
  }

  return `【個人化生理基準解析 (Demographic Calibration)】
本次分析的泳者性別為：${gender}，出生年月日為：${birthDate}。
1. 在計算 FINA Points 時，必須嚴格對應其性別的基準時間 (Base Time) 進行精算。
2. 在撰寫 efficiencyAnalysis 與 growthAdvice 時，必須考量其「年齡」所處的生理發展階段（如：青少年的神經肌肉徵召、成年人的最大攝氧量等），給出符合其年齡區間的科學評價與重訓建議。`;
}

function formatRaceEntries(entries: AnalyzeInputs["raceEntries"]) {
  if (!entries || entries.length === 0) {
    return "No race entries provided.";
  }

  return entries.map((entry, index) => (
    `Entry ${index + 1}: event ${entry.event}, total time ${entry.time}, pool length ${entry.poolLength}, splits by lap ${formatLapArray(entry.splits, "seconds")}, strokeCounts by lap ${formatLapArray(entry.strokeCounts, "strokes")}`
  )).join("\n");
}

function formatLapArray(values: number[] | undefined, unit: string) {
  if (!values || values.length === 0) {
    return "not provided";
  }

  return values.map((value, index) => `Lap ${index + 1}: ${value} ${unit}`).join("; ");
}

function buildVideoState(inputs: AnalyzeInputs, uploadedVideo: GeminiFile | null) {
  if (uploadedVideo?.uri) {
    return `Uploaded to Gemini Files API: ${uploadedVideo.uri}`;
  }

  if (inputs.videoStoragePath) {
    return `Firebase Storage object received but no Gemini file was attached: gs://${inputs.videoStorageBucket || "configured bucket"}/${inputs.videoStoragePath}`;
  }

  if (inputs.videoUrl) {
    return `Firebase Storage download URL received but no Gemini file was attached: ${inputs.videoUrl}`;
  }

  if (inputs.videoBase64) {
    return "Base64 video data was provided and staged through Gemini Files API.";
  }

  if (inputs.videoFileUri) {
    return `Video URI: ${inputs.videoFileUri}`;
  }

  return "No video provided.";
}

function getDisplayName(value?: string) {
  return value ? basename(value).slice(0, 512) : "swim-analysis-video";
}

function getVideoExtension(value: string | undefined, mimeType: string) {
  const existingExtension = value ? extname(value) : "";
  if (existingExtension) {
    return existingExtension;
  }

  if (mimeType === "video/quicktime") {
    return ".mov";
  }

  if (mimeType === "video/webm") {
    return ".webm";
  }

  if (mimeType === "video/x-matroska") {
    return ".mkv";
  }

  return ".mp4";
}

function stripBase64DataUrl(value: string) {
  const marker = ";base64,";
  const markerIndex = value.indexOf(marker);
  return markerIndex >= 0 ? value.slice(markerIndex + marker.length) : value;
}

function stripCodeFence(value: string) {
  return value
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();
}

function parseGeminiJsonResponse(text: string): AnalysisReport {
  try {
    return safeParseJSON(text) as AnalysisReport;
  } catch (error) {
    console.error("[Gemini JSON Parse Error] Failed to parse Gemini response:", error);
    console.error("\n--- RAW GEMINI RESPONSE START ---\n", text, "\n--- RAW GEMINI RESPONSE END ---\n");
    throw new Error("Gemini returned invalid JSON after schema-guided parsing. Please retry or inspect server logs for the raw response.");
  }
}

function safeParseJSON(rawText: string): unknown {
  const fencedText = stripCodeFence(rawText);
  const startIndex = fencedText.indexOf("{");
  const endIndex = fencedText.lastIndexOf("}");
  const jsonBlock = startIndex !== -1 && endIndex !== -1 && endIndex >= startIndex
    ? fencedText.slice(startIndex, endIndex + 1)
    : fencedText;
  const sanitized = sanitizeJsonControlCharacters(jsonBlock);

  return JSON.parse(sanitized);
}

function sanitizeJsonControlCharacters(value: string) {
  let result = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (escaped) {
      result += char;
      escaped = false;
      continue;
    }

    if (char === "\\") {
      result += char;
      escaped = true;
      continue;
    }

    if (char === "\"") {
      if (inString) {
        let j = i + 1;
        while (j < value.length && /[\s\r\n\t]/.test(value[j])) {
          j += 1;
        }
        const nextChar = j < value.length ? value[j] : "";
        const isClosingQuote = nextChar === "" || nextChar === "," || nextChar === "}" || nextChar === "]" || nextChar === ":";
        if (!isClosingQuote) {
          result += "\\\"";
          continue;
        }
        inString = false;
      } else {
        inString = true;
      }
      result += char;
      continue;
    }

    if (inString) {
      if (char === "\n") {
        result += "\\n";
      } else if (char === "\r") {
        result += "\\r";
      } else if (char === "\t") {
        result += "\\t";
      } else if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(char)) {
        continue;
      } else {
        result += char;
      }
      continue;
    }

    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(char)) {
      continue;
    }

    result += char;
  }

  return result;
}

function getGeminiModel() {
  return resolveGeminiModel(process.env.GEMINI_MODEL);
}

function resolveGeminiModel(configuredModel?: string) {
  const model = sanitizeEnvValue(configuredModel);

  if (!model) {
    return DEFAULT_GEMINI_MODEL;
  }

  const normalizedModel = model.toLowerCase();
  if (
    model === HIGH_ACCURACY_GEMINI_MODEL
    || normalizedModel === "pro"
    || normalizedModel === "highest"
    || normalizedModel === "high"
  ) {
    return HIGH_ACCURACY_GEMINI_MODEL;
  }

  if (model === DEFAULT_GEMINI_MODEL) {
    return DEFAULT_GEMINI_MODEL;
  }

  if (/^models\/gemini-2\.5-(flash|pro)$/.test(model)) {
    return model.replace(/^models\//, "");
  }

  console.warn(`Unsupported or deprecated GEMINI_MODEL "${model}". Falling back to ${DEFAULT_GEMINI_MODEL}.`);
  return DEFAULT_GEMINI_MODEL;
}

function sanitizeEnvValue(value: string | undefined) {
  return value
    ?.trim()
    .replace(/^['"]+|['"]+$/g, "")
    .trim();
}

function sleep(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
