import { CommonModule } from '@angular/common';
import { AfterViewInit, Component, ElementRef, OnInit, QueryList, ViewChild, ViewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf';
import { environment } from '../environments/environment';

type ConfidenceLevel = 'low' | 'high';
type ReviewTab = 'driver' | 'violations' | 'validation' | 'change-log';
type FieldStatus = 'pending' | 'accepted' | 'rejected' | 'editing';
type AppTheme = 'light' | 'dark';
type WorkflowMode = 'import' | 'review';
type UploadStatus = 'idle' | 'reading' | 'authenticating' | 'queued' | 'running' | 'done' | 'error';

interface SourceLLM {
  page: number;
  line_id?: string;
  bbox?: [number, number, number, number];
  class_name?: string;
}

interface FieldData {
  value: string | number;
  conf: string | number;
  line_id?: string | null;
  source_llm?: SourceLLM;
}

interface DriverRecord {
  [key: string]: unknown;
}

interface MvrDocument {
  drivers: DriverRecord[];
}

interface ReviewField {
  id: string;
  label: string;
  value: string;
  confidence: number;
  level: ConfidenceLevel;
  source: string;
  evidence: string;
  helper: string;
  mismatch?: string;
  required?: boolean;
  documentValue?: string;
  page?: number;
  lineId?: string;
  bbox?: [number, number, number, number];
  status: FieldStatus;
  rawName: string;
}

interface DetailItem {
  title: string;
  value: string;
  meta?: string;
  badge?: string;
  fields?: DetailPair[];
}

interface DetailPair {
  label: string;
  value: string;
}

interface DetailSection {
  id: string;
  title: string;
  count: number;
  items: DetailItem[];
  summary?: string;
}

interface ViolationItem {
  type: string;
  violationDate: string;
  convictionDate: string;
  stateCode: string;
  violationCode: string;
  description: string;
  speed: string;
  location: string;
  points: string;
  summary: string;
}

interface DriverSummary {
  index: number;
  name: string;
  initials: string;
  license: string;
  lowCount: number;
  filledPercent: number;
  averageConfidence: number;
}

const REVIEW_FIELDS = [
  'Order Date',
  'License Number',
  'Given Name',
  'Last Name',
  'State of Driver Record',
  'Rec Type',
  'Driver Address',
  'Driver City',
  'Driver State',
  'Driver ZIP',
  'Sex',
  'Weight',
  'Date of Birth',
  'Age',
  'Eye Color',
  'Height',
  'Hair Color',
  'Issue Date',
  'Expiration Date',
  'License Status',
  'Miscellaneous State Data',
  'Processed Date',
  'Years Of Experience',
] as const;

const LABELS: Record<string, string> = {
  'Years Of Experience': 'YRS Of EXP',
  'Date of Birth': 'DOB',
  'State of Driver Record': 'LIC State',
  'Driver ZIP': 'Driver Zip',
};

const FIELD_IDS: Record<string, string> = {
  'Order Date': 'order-date',
  'License Number': 'license-number',
  'Years Of Experience': 'years-exp',
  'Date of Birth': 'dob',
  'Given Name': 'given-name',
  'Last Name': 'last-name',
  'State of Driver Record': 'lic-state',
  'Rec Type': 'rec-type',
  'Driver Address': 'driver-address',
  'Driver City': 'driver-city',
  'Driver State': 'driver-state',
  'Driver ZIP': 'driver-zip',
  'Sex': 'sex',
  'Weight': 'weight',
  'Age': 'age',
  'Eye Color': 'eye-color',
  'Height': 'height',
  'Hair Color': 'hair-color',
  'Issue Date': 'issue-date',
  'Expiration Date': 'expiration-date',
  'License Status': 'license-status',
  'Miscellaneous State Data': 'misc-state-data',
  'Processed Date': 'processed-date',
};

const FALLBACK_CONFIDENCE: Record<string, number> = {
  'Order Date': 64,
  'License Number': 64,
  'Years Of Experience': 75,
  'Date of Birth': 68,
  'Given Name': 94,
  'Last Name': 90,
  'State of Driver Record': 96,
  'License Status': 90,
};

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnInit, AfterViewInit {
  private readonly apiConfig = environment.mvrApi;
  private readonly apiBaseUrl = this.apiConfig.baseUrl.replace(/\/$/, '');
  private readonly tokenUser = this.apiConfig.tokenUser;
  private readonly pollIntervalMs = this.apiConfig.pollIntervalMs;
  private readonly pollTimeoutMs = this.apiConfig.pollTimeoutMs;

  quote = {
    id: '1068524',
    insured: 'Ravi Choudhary',
    status: 'QS:RECEIVED',
  };

  readonly reasons = [
    '-- select reason --',
    'OCR / extraction error',
    'Document value is incorrect',
    'Falcon driver record is correct',
    'Manual reviewer correction',
    'Other',
  ];

  mode: 'list' | 'document' = 'list';
  workflowMode: WorkflowMode = 'import';
  activeTab: ReviewTab = 'driver';
  theme: AppTheme = 'dark';
  selectedReason = '-- select reason --';
  selectedFieldId = 'license-number';
  showSubmitModal = false;
  showCancelModal = false;
  submittedToFalcon = false;
  pdfFileName = '';
  selectedPdfFile: File | null = null;
  uploadStatus: UploadStatus = 'idle';
  uploadMessage = 'Upload the MVR PDF to begin AI extraction.';
  uploadError = '';
  batchId: number | string | null = null;
  pollAttempt = 0;
  mvrData: MvrDocument | null = null;
  activeDriverIndex = 0;
  pdfPageScale = 1.55;
  showDocumentMarks = true;
  renderedPdfPage = 1;
  detailSections: DetailSection[] = [];
  lowGroupOpen = true;
  highGroupOpen = false;
  openDetailSections: Record<string, boolean> = {};
  openDetailItems: Record<string, boolean> = {};
  openViolationItems: Record<string, boolean> = {};

  @ViewChildren('editValueInput') private readonly editValueInputs!: QueryList<ElementRef<HTMLInputElement>>;
  @ViewChild('pdfCanvas') private readonly pdfCanvas?: ElementRef<HTMLCanvasElement>;
  @ViewChild('pdfFrame') private readonly pdfFrame?: ElementRef<HTMLElement>;
  private pdfDocument: pdfjsLib.PDFDocumentProxy | null = null;
  private renderTask: pdfjsLib.RenderTask | null = null;
  private pdfSourceUrl = '';
  private pdfObjectUrl = '';
  private readonly editedFieldIds = new Set<string>();

  fields: ReviewField[] = [
    {
      id: 'license-number',
      label: 'License Number',
      value: '25252522',
      documentValue: 'LA 007812491',
      confidence: 64,
      level: 'low',
      source: 'MVR DOCUMENT',
      evidence: 'Driver License MVR Detail shows license reference LA 007812491.',
      mismatch: 'Current driver table contains 25252522 for Shubham Kumar.',
      helper: 'The document highlight does not match the current driver license number.',
      required: true,
      status: 'pending',
      rawName: 'License Number',
    },
    {
      id: 'years-exp',
      label: 'YRS Of EXP',
      value: '2 To 3',
      confidence: 75,
      level: 'low',
      source: 'MVR DOCUMENT',
      evidence: 'Years of Experience appears as 3.00 in the MVR document.',
      helper: 'Review the experience value in the highlighted document region.',
      required: true,
      status: 'pending',
      rawName: 'Years Of Experience',
    },
    {
      id: 'dob',
      label: 'DOB',
      value: '01/01/1990',
      confidence: 68,
      level: 'low',
      source: 'MVR DOCUMENT',
      evidence: 'Date of Birth appears as 09/06/1982 in the MVR detail.',
      helper: 'Review the highlighted DOB in the source PDF.',
      required: true,
      status: 'pending',
      rawName: 'Date of Birth',
    },
    {
      id: 'given-name',
      label: 'Given Name',
      value: 'SHUBHAM',
      confidence: 94,
      level: 'high',
      source: 'BROKER EMAIL',
      evidence: 'Broker submission lists SHUBHAM KUMAR as the active driver.',
      helper: 'High confidence field; review only if the source looks incorrect.',
      status: 'pending',
      rawName: 'Given Name',
    },
    {
      id: 'last-name',
      label: 'Last Name',
      value: 'KUMAR',
      confidence: 90,
      level: 'high',
      source: 'BROKER EMAIL',
      evidence: 'Broker submission lists SHUBHAM KUMAR as the active driver.',
      helper: 'High confidence field; review only if the source looks incorrect.',
      status: 'pending',
      rawName: 'Last Name',
    },
    {
      id: 'lic-state',
      label: 'LIC State',
      value: 'TX',
      confidence: 96,
      level: 'high',
      source: 'DRIVER FORM',
      evidence: 'Driver form lists TX as the license state.',
      helper: 'High confidence field; review only if the source looks incorrect.',
      status: 'pending',
      rawName: 'State of Driver Record',
    },
  ];

  constructor() {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js';
  }

  async ngOnInit(): Promise<void> {
    this.loadThemePreference();
  }

  async ngAfterViewInit(): Promise<void> {
    if (this.workflowMode === 'review') {
      await this.loadPdfDocument();
      await this.renderPdfPage(this.selectedPdfPage);
    }
  }

  get isDarkTheme(): boolean {
    return this.theme === 'dark';
  }

  get selectedField(): ReviewField {
    return this.fields.find((field) => field.id === this.selectedFieldId) ?? this.fields[0];
  }

  get selectedPdfPage(): number {
    return this.selectedField?.page ?? 1;
  }

  get pdfZoomPercent(): number {
    return Math.round(this.pdfPageScale * 100);
  }

  get documentHotspots(): ReviewField[] {
    if (!this.showDocumentMarks) return [];
    return this.lowFields.filter((field) => field.page === this.selectedPdfPage && field.bbox);
  }

  get pendingFields(): ReviewField[] {
    return this.fields.filter((field) => field.status === 'pending' || field.status === 'editing');
  }

  get totalFields(): number {
    return this.fields.length;
  }

  get completedFields(): number {
    return this.acceptedCount + this.rejectedCount;
  }

  get completionPercent(): number {
    return this.totalFields ? Math.round((this.completedFields / this.totalFields) * 100) : 0;
  }

  get lowFields(): ReviewField[] {
    return this.fields.filter((field) => field.level === 'low' && field.status !== 'accepted');
  }

  get highFields(): ReviewField[] {
    return this.fields.filter((field) => field.level === 'high');
  }

  get acceptedCount(): number {
    return this.fields.filter((field) => field.status === 'accepted').length;
  }

  get rejectedCount(): number {
    return this.fields.filter((field) => field.status === 'rejected').length;
  }

  get editedCount(): number {
    return this.editedFieldIds.size;
  }

  get validationCount(): number {
    return this.rejectedCount;
  }

  get violationCount(): number {
    const driver = this.currentDriver;
    const count = driver ? this.fieldValue(driver['Violations/Convictions Failure to Appear or Accidents - Count']) : '';
    return Number.parseInt(count, 10) || 0;
  }

  get violationSummary(): string {
    const driver = this.currentDriver;
    return driver ? this.fieldValue(driver['Violations/Convictions Failure to Appear or Accidents - Summary']) : '';
  }

  get violationItems(): ViolationItem[] {
    const driver = this.currentDriver;
    if (!driver) return [];

    return this.toArray(driver['Violations/Convictions Failure to Appear or Accidents']).map((record) => {
      const type = this.fieldValue(record['Type']) || 'VIOL';
      const violationDate = this.fieldValue(record['Violation Date']);
      const convictionDate = this.fieldValue(record['Conviction Date']);
      const stateCode = this.fieldValue(record['St Code']);
      const violationCode = this.fieldValue(record['Viol Code']);
      const description = this.fieldValue(record['Description']);
      const speed = this.fieldValue(record['Speed']);
      const location = this.fieldValue(record['Location']);
      const points = this.fieldValue(record['Points']);

      return {
        type,
        violationDate,
        convictionDate,
        stateCode,
        violationCode,
        description,
        speed,
        location,
        points,
        summary: [violationDate, type, description].filter(Boolean).join(' · '),
      };
    });
  }

  get activeDriverName(): string {
    const driver = this.currentDriver;
    return driver ? this.driverName(driver) : this.quote.insured;
  }

  get highConfidenceSummary(): string {
    return this.highFields.map((field) => field.label).join(' · ');
  }

  get driverSummaries(): DriverSummary[] {
    return (this.mvrData?.drivers ?? []).map((driver, index) => {
      const fields = this.buildReviewFields(driver);
      const filledCount = fields.filter((field) => field.value).length;
      const averageConfidence = fields.length
        ? Math.round(fields.reduce((total, field) => total + field.confidence, 0) / fields.length)
        : 0;

      return {
        index,
        name: this.driverName(driver),
        initials: this.driverInitials(driver),
        license: this.fieldValue(driver['License Number']) || 'No license',
        lowCount: fields.filter((field) => field.level === 'low').length,
        filledPercent: fields.length ? Math.round((filledCount / fields.length) * 100) : 0,
        averageConfidence,
      };
    });
  }

  private get currentDriver(): DriverRecord | undefined {
    return this.mvrData?.drivers[this.activeDriverIndex];
  }

  get isProcessingUpload(): boolean {
    return ['reading', 'authenticating', 'queued', 'running'].includes(this.uploadStatus);
  }

  get canProcessUpload(): boolean {
    return !!this.selectedPdfFile && !this.isProcessingUpload;
  }

  get selectedPdfSize(): string {
    if (!this.selectedPdfFile) return '';
    const sizeKb = this.selectedPdfFile.size / 1024;
    return sizeKb >= 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${Math.round(sizeKb)} KB`;
  }

  get uploadStepLabel(): string {
    const labels: Record<UploadStatus, string> = {
      idle: 'Ready',
      reading: 'Encoding PDF',
      authenticating: 'Authenticating',
      queued: 'Queued',
      running: 'Extracting',
      done: 'Ready for review',
      error: 'Needs attention',
    };
    return labels[this.uploadStatus];
  }

  openDocument(field: ReviewField): void {
    this.selectField(field);
  }

  backToList(): void {
    this.mode = 'list';
  }

  batchAcceptHigh(): void {
    this.highFields.forEach((field) => {
      field.confidence = 100;
      field.status = 'accepted';
    });
  }

  selectField(field: ReviewField, scrollToCard = false): void {
    this.selectedFieldId = field.id;
    this.selectedReason = '-- select reason --';
    void this.updatePdfPage(field.page ?? 1).then(() => this.scrollPdfToField(field));
    if (scrollToCard) {
      this.activeTab = 'driver';
      this.lowGroupOpen = true;
      setTimeout(() => this.scrollSelectedFieldIntoView(field.id));
    }
  }

  selectDocumentField(field: ReviewField): void {
    this.selectField(field, true);
  }

  acceptField(field: ReviewField): void {
    if (field.status === 'editing') {
      this.editedFieldIds.add(field.id);
    }
    field.status = 'accepted';
    this.selectedReason = '-- select reason --';
    this.selectNextPendingField();
  }

  editField(field: ReviewField): void {
    field.status = 'editing';
    this.selectField(field);
    setTimeout(() => this.editValueInputs.first?.nativeElement.focus());
  }

  cancelEdit(field: ReviewField): void {
    field.status = 'pending';
    this.editedFieldIds.delete(field.id);
    this.selectedReason = '-- select reason --';
  }

  rejectField(field: ReviewField): void {
    field.status = 'rejected';
    this.selectNextPendingField();
  }

  toggleTheme(): void {
    this.theme = this.isDarkTheme ? 'light' : 'dark';
    localStorage.setItem('mvr-review-theme', this.theme);
  }

  toggleDocumentMarks(): void {
    this.showDocumentMarks = !this.showDocumentMarks;
  }

  openSubmitModal(): void {
    this.submittedToFalcon = false;
    this.showSubmitModal = true;
  }

  closeSubmitModal(): void {
    this.showSubmitModal = false;
  }

  requestCancelReset(): void {
    this.showCancelModal = true;
  }

  closeCancelModal(): void {
    this.showCancelModal = false;
  }

  confirmCancelReset(): void {
    this.renderTask?.cancel();
    this.renderTask = null;
    this.pdfDocument = null;
    this.clearSelectedPdf();
    this.workflowMode = 'import';
    this.mode = 'list';
    this.activeTab = 'driver';
    this.selectedReason = '-- select reason --';
    this.selectedFieldId = 'license-number';
    this.showSubmitModal = false;
    this.showCancelModal = false;
    this.submittedToFalcon = false;
    this.mvrData = null;
    this.activeDriverIndex = 0;
    this.renderedPdfPage = 1;
    this.detailSections = [];
    this.openDetailSections = {};
    this.openDetailItems = {};
    this.openViolationItems = {};
    this.editedFieldIds.clear();
  }

  submitToFalcon(): void {
    this.submittedToFalcon = true;
    console.info('MVR review submitted to Falcon', {
      drivers: this.driverSummaries.length,
      reviewed: this.totalFields,
      accepted: this.acceptedCount,
      edited: this.editedCount,
      rejected: this.rejectedCount,
      pending: this.pendingFields.length,
    });
  }

  onPdfSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) this.setPdfFile(file);
    input.value = '';
  }

  onPdfDrop(event: DragEvent): void {
    event.preventDefault();
    const file = Array.from(event.dataTransfer?.files ?? []).find((item) => item.type === 'application/pdf' || item.name.toLowerCase().endsWith('.pdf'));
    if (file) this.setPdfFile(file);
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
  }

  clearSelectedPdf(event?: Event): void {
    event?.stopPropagation();
    if (this.pdfObjectUrl) URL.revokeObjectURL(this.pdfObjectUrl);
    this.selectedPdfFile = null;
    this.pdfObjectUrl = '';
    this.pdfSourceUrl = '';
    this.pdfFileName = '';
    this.batchId = null;
    this.pollAttempt = 0;
    this.uploadStatus = 'idle';
    this.uploadMessage = 'Upload the MVR PDF to begin AI extraction.';
    this.uploadError = '';
  }

  async processUploadedPdf(): Promise<void> {
    if (!this.selectedPdfFile || this.isProcessingUpload) return;

    this.uploadError = '';
    this.batchId = null;
    this.pollAttempt = 0;

    try {
      this.uploadStatus = 'reading';
      this.uploadMessage = 'Converting PDF to base64 for Falcon MVR extraction.';
      const fileData = await this.fileToBase64(this.selectedPdfFile);

      this.uploadStatus = 'authenticating';
      this.uploadMessage = 'Getting secure Falcon API token.';
      const token = await this.getMvrToken();

      this.uploadStatus = 'queued';
      this.uploadMessage = 'Submitting MVR batch to AI extraction service.';
      const batch = await this.submitMvrBatch(token, fileData, this.selectedPdfFile.name);
      this.batchId = batch.batch_id;
      this.uploadMessage = `Batch ${this.batchId} queued. Waiting for extraction results.`;

      const statusResponse = await this.pollMvrBatch(token, this.batchId);
      this.uploadStatus = 'done';
      this.uploadMessage = 'Extraction complete. Opening review workspace.';
      await this.loadApiResult(statusResponse);
    } catch (error) {
      this.uploadStatus = 'error';
      this.uploadError = error instanceof Error ? error.message : 'Unable to process MVR PDF.';
      this.uploadMessage = 'The upload could not be completed.';
    }
  }

  businessConfidence(field: ReviewField): number {
    return Math.max(0, Math.min(100, field.confidence - 11));
  }

  hotspotLeft(field: ReviewField): number {
    return this.bboxPoint(field, 0);
  }

  hotspotTop(field: ReviewField): number {
    return this.bboxPoint(field, 1);
  }

  hotspotWidth(field: ReviewField): number {
    if (!field.bbox) return 0;
    return Math.max((field.bbox[2] - field.bbox[0]) * 72 * this.pdfPageScale, 34);
  }

  hotspotHeight(field: ReviewField): number {
    if (!field.bbox) return 0;
    return Math.max((field.bbox[3] - field.bbox[1]) * 72 * this.pdfPageScale, 18);
  }

  toggleDetailSection(sectionId: string): void {
    this.openDetailSections[sectionId] = !this.openDetailSections[sectionId];
  }

  isDetailSectionOpen(sectionId: string): boolean {
    return this.openDetailSections[sectionId] ?? false;
  }

  toggleDetailItem(sectionId: string, index: number): void {
    const key = this.detailItemKey(sectionId, index);
    this.openDetailItems[key] = !this.openDetailItems[key];
  }

  isDetailItemOpen(sectionId: string, index: number): boolean {
    return this.openDetailItems[this.detailItemKey(sectionId, index)] ?? false;
  }

  toggleViolationItem(index: number): void {
    const key = this.violationItemKey(index);
    this.openViolationItems[key] = !this.openViolationItems[key];
  }

  isViolationItemOpen(index: number): boolean {
    return this.openViolationItems[this.violationItemKey(index)] ?? false;
  }

  selectDriver(index: number): void {
    const driver = this.mvrData?.drivers[index];
    if (!driver) return;

    this.activeDriverIndex = index;
    this.mode = 'list';
    this.activeTab = 'driver';
    this.selectedReason = '-- select reason --';
    this.applyDriver(driver);
  }

  private loadThemePreference(): void {
    const savedTheme = localStorage.getItem('mvr-review-theme');
    if (savedTheme === 'dark' || savedTheme === 'light') {
      this.theme = savedTheme;
    }
  }

  private applyDriver(driver: DriverRecord): void {
    this.pdfFileName = this.fieldValue(driver['File Name']) || this.selectedPdfFile?.name || 'MVR.pdf';
    this.quote = {
      id: this.fieldValue(driver['License Number']) || '1068524',
      insured: this.driverName(driver),
      status: 'QS:RECEIVED',
    };

    this.fields = this.buildReviewFields(driver);
    this.detailSections = this.buildDetailSections(driver);
    this.openDetailSections = this.detailSections.reduce<Record<string, boolean>>((sections, section) => {
      sections[section.id] = false;
      return sections;
    }, {});
    this.editedFieldIds.clear();
    this.submittedToFalcon = false;
    this.openDetailItems = {};
    this.openViolationItems = {};
    this.lowGroupOpen = true;
    this.highGroupOpen = false;
    this.selectedFieldId = this.lowFields[0]?.id ?? this.fields[0]?.id ?? '';
    if (this.pdfCanvas) void this.updatePdfPage(this.selectedField?.page ?? 1);
  }

  private buildReviewFields(driver: DriverRecord): ReviewField[] {
    return REVIEW_FIELDS.flatMap((fieldName) => {
      const field = driver[fieldName] as FieldData | undefined;
      if (!field) return [];
      return [this.toReviewField(fieldName, field)];
    });
  }

  private toReviewField(fieldName: string, field: FieldData): ReviewField {
    const confidence = this.confidenceFor(fieldName, field);
    const label = LABELS[fieldName] ?? fieldName;
    const value = this.fieldValue(field);
    const lineId = field.source_llm?.line_id || field.line_id || undefined;
    const page = field.source_llm?.page;
    const sourceClass = field.source_llm?.class_name;

    return {
      id: FIELD_IDS[fieldName] ?? this.slug(fieldName),
      label,
      value,
      documentValue: value,
      confidence,
      level: confidence >= 85 ? 'high' : 'low',
      source: fieldName === 'State of Driver Record' ? 'DRIVER FORM' : 'MVR DOCUMENT',
      evidence: `${label} appears in ${this.pdfFileName}${page ? ` on page ${page}` : ''}${
        lineId ? `, line ${lineId}` : ''
      }.`,
      helper:
        confidence >= 85
          ? 'High confidence field; review only if the source looks incorrect.'
          : `Review the highlighted ${label} in the source MVR document.`,
      mismatch:
        confidence < 85
          ? `Falcon driver record should be compared against extracted value ${value || '—'}.`
          : undefined,
      required: confidence < 85,
      page,
      lineId: sourceClass || lineId,
      bbox: field.source_llm?.bbox,
      status: 'pending',
      rawName: fieldName,
    };
  }

  private bboxPoint(field: ReviewField, index: 0 | 1): number {
    if (!field.bbox) return 0;
    return field.bbox[index] * 72 * this.pdfPageScale;
  }

  private scrollSelectedFieldIntoView(fieldId: string): void {
    const element = document.querySelector(`[data-field-id="${fieldId}"]`);
    element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  private detailItemKey(sectionId: string, index: number): string {
    return `${sectionId}-${index}`;
  }

  private violationItemKey(index: number): string {
    return `violation-${index}`;
  }

  private buildDetailSections(driver: DriverRecord): DetailSection[] {
    const licenseItems = this.licenseInformationItems(driver);
    const cdlItems = this.cdlMedicalItems(driver);

    return [
      {
        id: 'license-information',
        title: 'License Information',
        count: licenseItems.length,
        items: licenseItems,
        summary: this.fieldValue(driver['License Information - Summary']),
      },
      {
        id: 'cdl-medical',
        title: 'CDL Medical',
        count: cdlItems.length,
        items: cdlItems,
      },
    ];
  }

  private licenseInformationItems(driver: DriverRecord): DetailItem[] {
    return this.toArray(driver['License Information']).map((record, index) => {
      const type = this.fieldValue(record['Type']) || `License ${index + 1}`;
      const licenseClass = this.fieldValue(record['Class']);
      const issue = this.fieldValue(record['Issue Date']);
      const exp = this.fieldValue(record['Expiration Date']);
      const status = this.fieldValue(record['Status']) || 'VALID';
      const endorsements = this.fieldValue(record['Endorsements']);
      const restrictions = this.fieldValue(record['Restrictions']);

      return {
        title: type,
        value: index === 0 ? `License ${index + 1}` : type,
        badge: status,
        fields: [
          { label: 'Class', value: licenseClass || '—' },
          { label: 'Issue Date', value: issue || '—' },
          { label: 'Expiration Date', value: exp || '—' },
          { label: 'Endorsements', value: endorsements || '—' },
          { label: 'Restrictions', value: restrictions || '—' },
        ],
        meta: `${status}${exp ? ` · Exp: ${exp}` : ''}`,
      };
    });
  }

  private cdlMedicalItems(driver: DriverRecord): DetailItem[] {
    const cdl = driver['CDL Medical Information'];
    const records = Array.isArray(cdl) ? (cdl as DriverRecord[]) : cdl && typeof cdl === 'object' ? [cdl as DriverRecord] : [];

    return records.map((record) => {
      const status = this.fieldValue(record['Status']);
      const certType = this.fieldValue(record['Self Certificate Type']);
      const issued = this.fieldValue(record['Issued Date']);
      const exp = this.fieldValue(record['Expiration Date']);

      return {
        title: certType || 'CDL Medical',
        value: certType || 'No certificate type',
        badge: status || 'CERTIFIED',
        meta: exp ? `Exp: ${exp}` : undefined,
        fields: [
          { label: 'Certificate Type', value: certType || '—' },
          { label: 'Status', value: status || '—' },
          { label: 'Issued Date', value: issued || '—' },
          { label: 'Expiration Date', value: exp || '—' },
        ],
      };
    });
  }

  private toArray(value: unknown): DriverRecord[] {
    return Array.isArray(value) ? (value as DriverRecord[]) : [];
  }

  private async loadPdfDocument(): Promise<void> {
    if (this.pdfDocument) return;
    if (!this.pdfSourceUrl) return;
    this.pdfDocument = await pdfjsLib.getDocument(this.pdfSourceUrl).promise;
  }

  private async updatePdfPage(page: number): Promise<void> {
    await this.renderPdfPage(page);
  }

  private scrollPdfToField(field: ReviewField): void {
    if (!field.bbox || !this.pdfFrame) return;
    const frame = this.pdfFrame.nativeElement;
    const targetTop = this.hotspotTop(field) - frame.clientHeight / 2 + this.hotspotHeight(field) / 2;
    frame.scrollTo({
      left: frame.scrollLeft,
      top: Math.max(0, targetTop),
      behavior: 'smooth',
    });
  }

  private async renderPdfPage(pageNumber: number): Promise<void> {
    if (!this.pdfCanvas) return;
    await this.loadPdfDocument();
    if (!this.pdfDocument) return;

    this.renderTask?.cancel();
    const page = await this.pdfDocument.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const frameWidth = this.pdfFrame?.nativeElement.clientWidth ?? 0;
    const fitScale = frameWidth > 0 ? (frameWidth - 8) / baseViewport.width : this.pdfPageScale;
    this.pdfPageScale = Math.max(0.75, Math.min(1.65, Math.round(fitScale * 100) / 100));
    const viewport = page.getViewport({ scale: this.pdfPageScale });
    const canvas = this.pdfCanvas.nativeElement;
    const context = canvas.getContext('2d');
    if (!context) return;

    canvas.width = viewport.width;
    canvas.height = viewport.height;
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    context.clearRect(0, 0, canvas.width, canvas.height);
    this.renderedPdfPage = pageNumber;

    this.renderTask = page.render({ canvasContext: context, viewport });
    try {
      await this.renderTask.promise;
    } catch (error) {
      if ((error as Error).name !== 'RenderingCancelledException') {
        console.error('Unable to render PDF page', error);
      }
    }
  }

  private selectNextPendingField(): void {
    const nextField = this.lowFields.find((field) => field.status === 'pending' || field.status === 'editing');
    if (nextField) this.selectField(nextField);
  }

  private confidenceFor(fieldName: string, field: FieldData): number {
    const parsed = Number.parseFloat(String(field.conf));
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed * 100);
    return FALLBACK_CONFIDENCE[fieldName] ?? 80;
  }

  private fieldValue(field: unknown): string {
    if (!field || typeof field !== 'object' || !('value' in field)) return '';
    return String((field as FieldData).value ?? '').trim();
  }

  private driverName(driver: DriverRecord): string {
    const first = this.fieldValue(driver['Given Name']);
    const last = this.fieldValue(driver['Last Name']);
    return `${first} ${last}`.trim() || 'Unknown Driver';
  }

  private driverInitials(driver: DriverRecord): string {
    const first = this.fieldValue(driver['Given Name']).charAt(0);
    const last = this.fieldValue(driver['Last Name']).charAt(0);
    return `${first}${last || first}`.toUpperCase() || 'DR';
  }

  private slug(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  }

  private setPdfFile(file: File): void {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      this.uploadStatus = 'error';
      this.uploadError = 'Only PDF files are supported for MVR extraction.';
      return;
    }

    if (this.pdfObjectUrl) URL.revokeObjectURL(this.pdfObjectUrl);
    this.selectedPdfFile = file;
    this.pdfFileName = file.name;
    this.pdfObjectUrl = URL.createObjectURL(file);
    this.pdfSourceUrl = this.pdfObjectUrl;
    this.uploadStatus = 'idle';
    this.uploadError = '';
    this.uploadMessage = 'PDF selected. Start processing when ready.';
  }

  private fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Unable to read the selected PDF.'));
      reader.onload = () => {
        const result = String(reader.result ?? '');
        resolve(result.includes(',') ? result.split(',')[1] : result);
      };
      reader.readAsDataURL(file);
    });
  }

  private async getMvrToken(): Promise<string> {
    const response = await fetch(`${this.apiBaseUrl}/get-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(this.tokenUser),
    });

    if (!response.ok) {
      throw new Error(`Token request failed (${response.status}).`);
    }

    const data = (await response.json()) as { token?: string };
    if (!data.token) throw new Error('Token response did not include a token.');
    return data.token;
  }

  private async submitMvrBatch(token: string, fileData: string, fileName: string): Promise<{ batch_id: number | string }> {
    const payload = {
      quote_id: `BATCH-MVR-${Date.now()}`,
      callback_url: this.apiConfig.callbackUrl,
      include_bbox: String(this.apiConfig.includeBbox),
      include_highlighted_pdf: String(this.apiConfig.includeHighlightedPdf),
      files: [
        {
          file_name: fileName,
          file_data: fileData,
        },
      ],
    };

    const response = await fetch(`${this.apiBaseUrl}/get-mvr-data-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok && response.status !== 202) {
      throw new Error(`MVR batch request failed (${response.status}).`);
    }

    const data = (await response.json()) as { batch_id?: number | string };
    if (!data.batch_id) throw new Error('Batch response did not include batch_id.');
    return { batch_id: data.batch_id };
  }

  private async pollMvrBatch(token: string, batchId: number | string): Promise<Record<string, unknown>> {
    const startedAt = Date.now();
    const completedStatuses = new Set(['completed', 'complete', 'done']);
    const failedStatuses = new Set(['failed', 'error']);

    while (Date.now() - startedAt < this.pollTimeoutMs) {
      this.pollAttempt += 1;
      this.uploadStatus = 'running';
      this.uploadMessage = `Batch ${batchId} is processing. Status check ${this.pollAttempt}.`;

      const response = await fetch(`${this.apiBaseUrl}/get-mvr-batch-status?batch_id=${encodeURIComponent(String(batchId))}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`Batch status request failed (${response.status}).`);
      }

      const data = (await response.json()) as Record<string, unknown>;
      const status = String(data['status'] ?? '').toLowerCase();

      if (completedStatuses.has(status)) return data;
      if (failedStatuses.has(status)) throw new Error(`MVR batch ended with status "${status}".`);

      await this.delay(this.pollIntervalMs);
    }

    throw new Error('MVR batch polling timed out.');
  }

  private async loadApiResult(response: Record<string, unknown>): Promise<void> {
    const results = Array.isArray(response['results']) ? (response['results'] as Record<string, unknown>[]) : [];
    const firstResult = results[0];
    const result = firstResult?.['result'] as MvrDocument | undefined;
    const drivers = result?.drivers;

    if (!Array.isArray(drivers) || !drivers.length) {
      throw new Error('API response did not include driver extraction results.');
    }

    this.mvrData = { drivers };
    this.activeDriverIndex = 0;
    this.workflowMode = 'review';
    this.pdfDocument = null;
    this.applyDriver(drivers[0]);

    if (!this.pdfSourceUrl) {
      const fileUrl = this.fieldValue(drivers[0]['File URL']);
      this.pdfSourceUrl = fileUrl;
    }

    setTimeout(() => {
      void this.loadPdfDocument().then(() => this.renderPdfPage(this.selectedPdfPage));
    });
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
