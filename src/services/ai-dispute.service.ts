import { GoogleGenerativeAI, Part } from '@google/generative-ai';
import { IDisputeClaim, IAiDisputeAnalysis } from '../models/DisputeClaim.model';

class AiDisputeService {
  private genAI: GoogleGenerativeAI | null = null;

  constructor() {
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey) {
      this.genAI = new GoogleGenerativeAI(apiKey);
    }
  }

  private getClient(): GoogleGenerativeAI {
    if (!this.genAI) {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        throw new Error('GEMINI_API_KEY is not configured in environment variables');
      }
      this.genAI = new GoogleGenerativeAI(apiKey);
    }
    return this.genAI;
  }

  /**
   * Helper to download an image or video from URL and convert to Gemini Part
   */
  private async urlToGenerativePart(url: string, defaultMime: string = 'image/jpeg'): Promise<Part | null> {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        console.warn(`Failed to fetch media from ${url}: status ${response.status}`);
        return null;
      }

      const contentType = response.headers.get('content-type') || defaultMime;
      const arrayBuffer = await response.arrayBuffer();
      const base64Data = Buffer.from(arrayBuffer).toString('base64');

      return {
        inlineData: {
          data: base64Data,
          mimeType: contentType.split(';')[0],
        },
      };
    } catch (err: any) {
      console.error(`Error loading media for AI analysis (${url}):`, err.message);
      return null;
    }
  }

  /**
   * Run Forensic Multimodal AI Comparison between Admin Packing Evidence and Customer Received Evidence
   */
  public async analyzeDispute(claim: IDisputeClaim): Promise<IAiDisputeAnalysis> {
    const client = this.getClient();
    // Using gemini-2.5-flash or gemini-1.5-flash for high multimodal precision
    const model = client.getGenerativeModel({
      model: process.env.GEMINI_VISION_MODEL || 'gemini-2.5-flash',
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.2, // Low temperature for factual forensic evaluation
      },
    });

    const parts: (string | Part)[] = [];

    // System instruction & prompt
    const prompt = `
Aap ek Senior Forensic E-Commerce Loss Prevention & Fraud Investigation Specialist AI hain.
Aapka kaam hai ek disputed order claim ko bariki se analyze karna aur decide karna ki sach kya hai:
1. Kya customer sach bol raha hai aur genuinely defective/wrong item receive hua?
2. Kya warehouse/seller ne packing ke time par galat item bheja tha (Seller mistake)?
3. Kya transit me delivery partner / courier se package tampered/damage hua ya chori hui (Courier fraud)?
4. Kya customer intentionally fraud claim kar raha hai (e.g. purana toota item swap karna, fake photo)?

=== ORDER & PRODUCT DETAILS ===
Product Name: ${claim.orderItem.productName}
Claim Reason: ${claim.reason}
Customer Statement: "${claim.userDescription}"
Warehouse Dispatch Weight: ${claim.adminEvidence.dispatchWeightGrams ? `${claim.adminEvidence.dispatchWeightGrams} grams` : 'Not recorded'}
Admin Barcode / Serial Scanned: ${claim.adminEvidence.barcodeScanned || 'None'}
Admin Warehouse Notes: "${claim.adminEvidence.notes || 'None'}"

=== EVIDENCE TO COMPARE ===
Neeche humne do sets of visual media provide kiye hain:
- SET A: ADMIN / WAREHOUSE PACKING EVIDENCE (Item dispatch ke time ka video/photos)
- SET B: CUSTOMER UNBOXING & EVIDENCE (Customer ko delivery milne par ka photo/video)

=== INVESTIGATION CHECKLIST ===
1. PACKAGING TAPE & BOX CONDITION:
   - Admin packing me kya branded security tape thi?
   - Customer proof me kya tape pe double-layering, cut marks, ya plain clear cello-tape dikh rahi hai? (Ye clear transit tampering ka sign hai).
2. PRODUCT MATCH:
   - Kya item exact wahi model, color, brand tags aur specs hai jo warehouse se pack ho raha tha?
   - Agar wrong product hai: Kya admin video me hi galat pack ho gaya tha ya customer ne koi alag product dikhaya hai?
3. DAMAGE NATURE:
   - Kya damage transit ke impact (box crushed/dented) jaisa lag raha hai?
   - Kya manufacturing defect hai?
   - Ya user-inflicted / intentional physical damage hai?
4. UNBOXING CONTINUITY:
   - Agar unboxing video hai, kya video bina cuts ke continuous hai aur box seal kholte hue dikh raha hai?

Strictly respond with the following JSON schema:
{
  "verdict": "CUSTOMER_GENUINE" | "SELLER_MISTAKE" | "COURIER_TAMPERING_FRAUD" | "SUSPECTED_CUSTOMER_FRAUD" | "INCONCLUSIVE",
  "confidenceScore": number, // 0 to 100 percentage
  "summaryHindi": string, // Clear, human-readable summary in conversational Hindi for admin
  "summaryEnglish": string, // Technical executive summary in English
  "keyObservations": string[], // List of 4-6 bullet points explaining exact visual facts observed
  "packagingTapeTampered": boolean,
  "itemMismatchDetected": boolean,
  "damageTypeDetected": "transit_impact" | "manufacturing_defect" | "user_inflicted" | "none",
  "recommendedAction": "REFUND" | "REPLACE" | "REJECT" | "COURIER_CLAIM" | "MANUAL_INSPECTION"
}
`;

    parts.push(prompt);

    // Attach Admin Evidence Media (Set A)
    parts.push('\n--- [SET A: ADMIN WAREHOUSE PACKING PROOFS] ---\n');
    for (let i = 0; i < (claim.adminEvidence.packingPhotos || []).length; i++) {
      const p = claim.adminEvidence.packingPhotos[i];
      const part = await this.urlToGenerativePart(p.url, 'image/jpeg');
      if (part) {
        parts.push(`Admin Packing Photo #${i + 1}:`);
        parts.push(part);
      }
    }
    if (claim.adminEvidence.packingVideo?.url) {
      const videoPart = await this.urlToGenerativePart(claim.adminEvidence.packingVideo.url, 'video/mp4');
      if (videoPart) {
        parts.push('Admin Packing Video:');
        parts.push(videoPart);
      }
    }

    // Attach Customer Evidence Media (Set B)
    parts.push('\n--- [SET B: CUSTOMER UNBOXING & RECEIVED PROOFS] ---\n');
    for (let i = 0; i < (claim.userEvidence.photos || []).length; i++) {
      const p = claim.userEvidence.photos[i];
      const part = await this.urlToGenerativePart(p.url, 'image/jpeg');
      if (part) {
        parts.push(`Customer Evidence Photo #${i + 1}:`);
        parts.push(part);
      }
    }
    for (let i = 0; i < (claim.userEvidence.videos || []).length; i++) {
      const v = claim.userEvidence.videos[i];
      const videoPart = await this.urlToGenerativePart(v.url, 'video/mp4');
      if (videoPart) {
        parts.push(`Customer Evidence Video #${i + 1}:`);
        parts.push(videoPart);
      }
    }

    try {
      const result = await model.generateContent(parts);
      const responseText = result.response.text();

      // Clean and parse JSON
      const cleaned = responseText.replace(/```json/g, '').replace(/```/g, '').trim();
      const parsed = JSON.parse(cleaned);

      return {
        verdict: parsed.verdict || 'INCONCLUSIVE',
        confidenceScore: Math.min(100, Math.max(0, Number(parsed.confidenceScore) || 50)),
        summaryHindi: parsed.summaryHindi || 'AI ne dono paksho ke visual proof analyze kar liye hain.',
        summaryEnglish: parsed.summaryEnglish || 'Evidence analyzed by AI.',
        keyObservations: Array.isArray(parsed.keyObservations) ? parsed.keyObservations : [],
        packagingTapeTampered: Boolean(parsed.packagingTapeTampered),
        itemMismatchDetected: Boolean(parsed.itemMismatchDetected),
        damageTypeDetected: parsed.damageTypeDetected || 'none',
        recommendedAction: parsed.recommendedAction || 'MANUAL_INSPECTION',
        analyzedAt: new Date(),
        rawResponse: responseText,
      };
    } catch (err: any) {
      console.error('Gemini dispute analysis failed:', err);
      // Return a safe fallback report so workflow does not crash
      return {
        verdict: 'INCONCLUSIVE',
        confidenceScore: 0,
        summaryHindi: 'Media format ya network connectivity issue ke kaaran automated analysis complete nahi ho paya. Kripya manually review karein.',
        summaryEnglish: `Automated review failed: ${err.message}. Please review manually.`,
        keyObservations: ['Automated visual processing encountered an error', err.message],
        packagingTapeTampered: false,
        itemMismatchDetected: false,
        damageTypeDetected: 'none',
        recommendedAction: 'MANUAL_INSPECTION',
        analyzedAt: new Date(),
        rawResponse: String(err),
      };
    }
  }
}

export const aiDisputeService = new AiDisputeService();
export default aiDisputeService;

