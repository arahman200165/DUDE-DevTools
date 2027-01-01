import { Value } from 'typebox/value';
import Type from 'typebox';
import type { TSchema, Static } from 'typebox';
import {
  HUB_STANDBY_PATHS, StandbyRepositoriesResponse, StandbyObjectsResponse, standbyObjectsPath, standbyObjectPath,
  HUB_UPLOADS_PATH, uploadPath, uploadChunkPath, uploadCompletePath, ingestUploadPath, ingestUploadChunkPath, ingestUploadCompletePath, HUB_SAVESPHERE_CAPTURE_PATH, SaveSphereCaptureResponse, IngestOriginsResponse, UPLOAD_CHUNK_HASH_HEADER, UPLOAD_CONTENT_TYPE, UploadSession, UploadChunkResponse, UploadCompleteResponse, UploadOpenSessionsResponse,
  HUB_SAVESPHERE_RECOGNITION_PATH, HUB_SAVESPHERE_RECOGNITION_SETTINGS_PATH, HUB_SAVESPHERE_RECOGNITION_RERUN_PREVIEW_PATH, HUB_SAVESPHERE_RECOGNITION_RERUN_PATH,
  SaveSphereRecognitionStatus, SaveSphereRecognitionSettings, SaveSphereRecognitionSettingsUpdate, SaveSphereRecognitionRerunPreview, SaveSphereRecognitionRerunRequest, SaveSphereRecognitionRerunResponse,
  HUB_SAVESPHERE_PATHS, SaveSphereItem, SaveSphereItemPage, SaveSphereItemUpdateResult, SaveSphereErrorEnvelope, SaveSphereCollection, SaveSphereCollectionsResponse, SaveSphereCollectionTreeResponse,
  SaveSphereMembershipAddedResponse, SaveSphereMembershipRemovedResponse, SaveSphereTagsResponse, SaveSphereTag, SaveSphereTagMergeResponse, SaveSphereTagAddedResponse, SaveSphereTagRemovedResponse,
  SaveSphereLink, SaveSphereLinksResponse, SaveSphereBacklinksResponse, SaveSphereFeedResponse, SaveSphereDocStateResponse, SaveSphereDocPushResponse, SaveSphereDocPullResponse,
  saveSphereItemPath, saveSphereItemTrashPath, saveSphereItemRestorePath, saveSphereItemResolveReviewPath, saveSphereItemTagsPath, saveSphereItemTagPath, saveSphereItemLinksPath, saveSphereItemBacklinksPath,
  saveSphereCollectionPath, saveSphereCollectionTrashPath, saveSphereCollectionRestorePath, saveSphereCollectionItemsPath, saveSphereCollectionItemPath, saveSphereTagPath, saveSphereTagMergePath, saveSphereLinkPath,
  savesphereItemDocPath, savesphereItemDocUpdatesPath,
  HUB_SAVESPHERE_SEARCH_PATH, SaveSphereSearchResponse,
  HUB_SAVESPHERE_INBOX_PATHS, saveSphereInboxItemTriagePath, SaveSphereInboxListResponse, SaveSphereInboxCount, SaveSphereInboxTriageResponse, SaveSphereInboxBulkResponse,
  HUB_SAVESPHERE_LINK_FETCH_SETTINGS_PATH, saveSphereBookmarkPath, SaveSphereBookmarkView, saveSphereBookmarkRefetchPath, SaveSphereBookmarkRefetchResponse, SaveSphereLinkFetchSettings,
  HUB_SAVESPHERE_ARCHIVE_SETTINGS_PATH, saveSphereBookmarkArchivePath, SaveSphereArchiveSettings, SaveSphereBookmarkArchiveResponse,
  HUB_INGEST_MAIL_PATH, HUB_SAVESPHERE_MAIL_ALLOWLIST_PATH, HUB_SAVESPHERE_MAIL_SETTINGS_PATH, MAIL_INGEST_CONTENT_TYPE, MAIL_INGEST_HEADERS, MailAllowlistResponse, MailIngestResponse, MailSettingsResponse,
  HUB_SAVESPHERE_MAIL_WORKER_DEPLOY_PATH, MailWorkerDeployRequest, MailWorkerDeployResponse,
  HUB_SAVESPHERE_MAIL_CONNECTIONS_PATH, HUB_SAVESPHERE_GMAIL_CONSENT_PATH, saveSphereGmailConsentStatusPath, saveSphereMailConnectionPath,
  HUB_SAVESPHERE_GRAPH_CONNECTIONS_PATH, HUB_SAVESPHERE_GRAPH_CONSENT_PATH, saveSphereGraphConsentStatusPath, saveSphereGraphConnectionPath,
  GraphConsentRequest, GraphConsentStart, GraphConsentStatus, GraphConnection, GraphConnectionsResponse, GraphConnectionPollResponse, GraphConnectionRemoveResponse, GraphFoldersResponse, GraphWatchRequest, GraphTeamsRequest,
  HUB_SAVESPHERE_IMAP_CONNECTIONS_PATH, saveSphereImapConnectionPath,
  ImapCreateRequest, ImapSetFolderRequest, ImapConnection, ImapConnectionsResponse, ImapConnectionPollResponse, ImapConnectionRemoveResponse, ImapFoldersResponse,
  GmailConsentRequest, GmailConsentStart, GmailConsentStatus, MailConnection, MailConnectionsResponse, MailConnectionPollResponse, MailConnectionRemoveResponse,
  HUB_SAVESPHERE_HISTORY_SETTINGS_PATH, SaveSphereHistoryResponse, SaveSphereHistoryCompareResponse, SaveSphereHistoryRestoreResponse, SaveSphereHistorySettings,
  saveSphereItemHistoryPath, saveSphereItemHistoryComparePath, saveSphereItemVersionRestorePath, saveSphereItemNamedVersionPath, SaveSphereHistoryVersion, SaveSphereNameVersionRequest,
  HUB_SAVESPHERE_TRASH_PATH, HUB_SAVESPHERE_PURGE_PREVIEW_PATH, HUB_SAVESPHERE_PURGE_PATH, SaveSphereTrashSummary, SaveSpherePurgePreview, SaveSpherePurgeResponse,
  HUB_SAVESPHERE_TYPES_PATH, HUB_SAVESPHERE_TYPES_REORDER_PATH, HUB_SAVESPHERE_PROPERTIES_PATH, HUB_SAVESPHERE_PROPERTIES_REORDER_PATH,
  saveSphereTypePath, saveSphereTypeMoveItemsPreviewPath, saveSphereTypeMoveItemsPath, saveSpherePropertyPath, saveSpherePropertyKindChangePreviewPath, saveSpherePropertyKindChangePath, saveSpherePropertyBulkSetPreviewPath, saveSphereItemPropertiesPath, saveSphereItemComputedPath, saveSphereItemOpenedPath, SaveSphereItemComputedResponse, SaveSphereItemOpenedResponse, saveSphereItemPropertyPath,
  SaveSphereItemTypeEntry, SaveSphereTypesResponse, SaveSphereTypeDetailResponse, SaveSphereTypeMovePreview, SaveSphereTypeMoveResponse, SaveSpherePropertyDef, SaveSpherePropertiesResponse, SaveSpherePropertyDeleteResponse,
  SaveSpherePropertyKindChangePreview, SaveSpherePropertyKindChangeResponse, SaveSpherePropertyBulkSetPreview, SaveSphereItemPropertiesResponse, SaveSphereItemPropertiesWriteResponse,
  HUB_SAVESPHERE_VIEWS_PATH, HUB_SAVESPHERE_VIEWS_REORDER_PATH, HUB_SAVESPHERE_QUERY_EVALUATE_PATH, saveSphereViewPath, saveSphereViewEvaluatePath, SaveSphereQueryIssues, SaveSphereView, SaveSphereViewsResponse, SaveSphereQueryResult,
  HUB_SAVESPHERE_SAVED_SEARCHES_PATH, HUB_SAVESPHERE_SAVED_SEARCHES_REORDER_PATH, saveSphereSavedSearchPath, saveSphereSavedSearchEvaluatePath, saveSphereSavedSearchSmartCollectionPath, saveSphereCollectionMembersPath,
  saveSphereCollectionFreezePreviewPath, saveSphereCollectionFreezeConfirmPath, saveSphereCollectionFreezeUndoPath, SaveSphereSavedSearch, SaveSphereSavedSearchesResponse, SaveSphereSmartCollection,
  SaveSphereSmartCollectionFreezePreview, SaveSphereSmartCollectionFreezeResponse, SaveSphereSmartCollectionFreezeUndoResponse,
  HUB_SAVESPHERE_TASKS_SUMMARY_PATH, saveSphereTaskCompletePath, saveSphereTaskCompleteUndoPath, saveSphereTaskCompletionsPath, SaveSphereTaskCompleteResponse, SaveSphereTaskCompleteUndoResponse,
  SaveSphereTaskCompletionsResponse, SaveSphereTasksSummary, saveSphereTaskSkipPath, saveSphereTaskSkipUndoPath, SaveSphereTaskSkipResponse, SaveSphereTaskSkipUndoResponse,
  HUB_SAVESPHERE_REMINDERS_PATH, HUB_SAVESPHERE_REMINDERS_RESCHEDULE_PATH, HUB_SAVESPHERE_REMINDERS_SETTINGS_PATH, saveSphereReminderPath, SaveSphereReminder, SaveSphereReminderDeleteResponse,
  SaveSphereReminderSettings, SaveSphereRemindersRescheduleResponse, SaveSphereRemindersResponse,
  HUB_SAVESPHERE_CARDS_MAKE_CONFIRM_PATH, HUB_SAVESPHERE_CARDS_MAKE_PREVIEW_PATH, HUB_SAVESPHERE_CARDS_RESET_CONFIRM_PATH, HUB_SAVESPHERE_CARDS_RESET_PREVIEW_PATH, HUB_SAVESPHERE_CARDS_RESET_UNDO_PATH,
  HUB_SAVESPHERE_CARDS_SETTINGS_PATH, HUB_SAVESPHERE_DECKS_EXPORT_PATH, HUB_SAVESPHERE_DECKS_PATH, saveSphereCardPath, saveSphereDeckQueuePath, SaveSphereCardReviewResponse, SaveSphereCardsMakePreview, SaveSphereCardsMakeResponse,
  SaveSphereCardsResetPreview, SaveSphereCardsResetResponse, SaveSphereCardsResetUndoResponse, SaveSphereDecksResponse, SaveSphereQueueResponse, SaveSphereSrsSettings,
  HUB_SAVESPHERE_GRAPH_GLOBAL_PATH, HUB_SAVESPHERE_GRAPH_LOCAL_PATH, HUB_SAVESPHERE_JOURNAL_ENTRIES_PATH, HUB_SAVESPHERE_JOURNAL_ON_THIS_DAY_PATH, HUB_SAVESPHERE_JOURNAL_OPEN_PATH, SaveSphereGraphResponse, SaveSphereJournalEntriesResponse, SaveSphereJournalOnThisDayResponse, SaveSphereJournalOpenResponse,
  SaveSpherePdfExportStatus, saveSpherePdfExportPath, saveSpherePdfExportJobPath,
  SaveSphereAnnotationLayer, saveSphereAnnotationLayerPath, saveSphereReplicaAnnotationLayerPath, SaveSphereAttachment, SaveSphereAttachmentsResponse, saveSphereItemAttachmentsPath, saveSphereAttachmentTrashPath, saveSphereAttachmentRestorePath, saveSphereBlobPath,
  HUB_SAVESPHERE_REPLICA_PATHS, saveSphereReplicaBlobPath, saveSphereReplicaItemAttachmentsPath, saveSphereReplicaItemDocPath, saveSphereReplicaItemDocUpdatesPath,
  SaveSphereReplicaState, SaveSphereReplicaPreview, SaveSphereReplicaBudget, SaveSphereReplicaFeedResponse, SaveSphereReplicaOpsResponse,
  SaveSphereReplicaEntitiesResponse, SaveSphereReplicaEntityRef,
  HUB_SAVESPHERE_EXPORT_PATHS, saveSphereExportJobPath, saveSphereExportDownloadPath, SaveSphereExportPreview, SaveSphereExportJob, SaveSphereExportJobsResponse, SaveSphereExportDeleteResponse,
  HUB_SAVESPHERE_IMPORT_PATHS, saveSphereImportJobPath, SaveSphereImportPreview, SaveSphereImportJob, SaveSphereImportJobsResponse,
  HUB_SAVESPHERE_IMPORTS_PATHS, HUB_SAVESPHERE_IMPORTS_GRAPH_PATH, saveSphereImportRunFetchPath, SaveSphereImportGraphStartRequest, SaveSphereImportGraphFetchRequest, saveSphereImportRunPath, saveSphereImportRunPreviewPath, saveSphereImportRunCommitPath, saveSphereImportRunCancelPath, saveSphereImportRunReportPath,
  SaveSphereImportSourcesResponse, SaveSphereImportRun, SaveSphereImportRunsResponse, SaveSphereImportRunPreview, SaveSphereImportReport,
  HUB_SAVESPHERE_VAULT_PATHS, saveSphereVaultItemPath, saveSphereVaultItemTrashPath, saveSphereVaultItemRestorePath, saveSphereVaultItemCopyPath, saveSphereVaultRevisionsPath, saveSphereVaultRevisionPath,
  saveSphereVaultFilesPath, saveSphereVaultFileChunkPath, saveSphereVaultFileCompletePath, saveSphereVaultFileDeletePreviewPath, saveSphereVaultFileDeletePath,
  SaveSphereVaultFile, SaveSphereVaultFileBeginResponse, SaveSphereVaultFileChunk, SaveSphereVaultFileChunkAck, SaveSphereVaultFileDeletePreview, SaveSphereVaultFileDeleteResponse, SaveSphereVaultFileListResponse,
  type SaveSphereVaultClient, type SaveSphereVaultDesktopLockReason, SaveSphereVaultStatus, SaveSphereVaultCreateResponse, SaveSphereVaultLockResponse, SaveSphereVaultItem, SaveSphereVaultItemSummary, SaveSphereVaultUpdateResponse, SaveSphereVaultListResponse,
  SaveSphereVaultRevisionsResponse, SaveSphereVaultCopyResponse, SaveSphereVaultRotateResponse, SaveSphereVaultDestroyPreview, SaveSphereVaultDestroyResponse, SaveSphereVaultTokenResponse, SaveSphereVaultMovePreview, SaveSphereVaultMoveRequest, SaveSphereVaultMoveResponse,
  HUB_API_PREFIX, HUB_OIDC_PATHS, HUB_INGEST_PATHS, ingestRevokePath, ingestRevokePreviewPath, IngestTokenListResponse, IngestTokenCreateResponse, IngestTokenRevokePreview, IngestPingResponse, OidcStatusResponse, OidcStartResponse, OidcLinkCompleteResponse, OidcAccountsResponse, OidcUnlinkPreview, HUB_GUEST_PATHS, GuestStartResponse, GuestSessionResponse, HUB_GUEST_VIEW_PATHS, guestSharePath, guestShareItemsPath, guestItemPath, guestItemDocumentPath, SaveSphereGuestDocumentResponse, HUB_GUEST_CONTENT_PATHS, guestNotebookPath, guestNotebookItemsPath, guestNestedNotebooksPath, guestItemTrashPath, guestItemRestorePath, guestShareTrashPath, guestItemMovePath, guestItemTagsPath, guestItemTagRemovePath, guestItemPropertiesPath, guestItemTaskPath, guestItemTaskCompletePath, SaveSphereGuestTaskWriteResponse, HUB_GUEST_UPLOADS_PATH, guestUploadPath, guestUploadChunkPath, guestUploadCompletePath, SaveSphereGuestItemWriteResponse, SaveSphereGuestNotebookWriteResponse, SaveSphereGuestTagsResponse, SaveSphereGuestEditablePropertiesResponse, SaveSphereGuestPropertyResponse, SaveSphereGuestAttachResponse, SaveSphereGuestAnnotationLayerResponse, guestAnnotationLayerPath, guestAttachmentsPath, guestAttachmentPath, guestItemExportPath, guestShareExportPath, guestHistoryPath, guestVersionPath, SaveSphereGuestSearchResponse, SaveSphereGuestAttachmentsResponse, SaveSphereGuestHistoryResponse, SaveSphereGuestVersionResponse, SaveSphereGuestSharesResponse, SaveSphereGuestShareResponse, SaveSphereGuestItemsResponse, SaveSphereGuestItemResponse, HelloResponse, ErrorEnvelope, checkProtocolCompatibility,
  BootstrapResponse, TlsCertificatesResponse, AuditListResponse, SecurityAlertsResponse, PresenceResponse, HUB_PRESENCE_PATH, HubJobsResponse, HUB_JOBS_PATH, HubQueueStatusResponse, HUB_QUEUE_PATH, HubProvisioningResponse, HUB_PROVISIONING_PATH, HubTunnelStatusResponse, HUB_TUNNEL_PATH, HubNotificationsResponse, HUB_NOTIFICATIONS_PATH, CollabRoom, CollabRoomsResponse, HUB_COLLAB_ROOMS_PATH, KeepCollabRoomResponse, CollabDocumentsResponse, HUB_COLLAB_DOCUMENTS_PATH, CollabHistoryResponse, CollabSnapshotResponse, CollabRestoreResponse, HUB_COLLAB_HISTORY_PATH, HubDiagnosticsReport, ReachabilityEchoResponse, BackupStatusResponse,
  EnrollResponse, DeviceChallengeResponse, DeviceRecoveryChallengeResponse, DeviceTokenResponse, DeviceInfo, DeviceListResponse, OwnerBearerResponse, PairingCodeResponse,
  OkResponse, ConfirmPreview, SessionListResponse, RecoveryCodesResponse,
  StepUpResponse, ChangePasswordResponse,
  SignInResponse, CurrentSessionResponse, OwnerResetResponse,
  SyncPushResponse, SyncChangesResponse, SyncSnapshotResponse, SyncStateResponse, SyncSummary, SyncClearPreview, SyncClearResponse, SYNC_PATHS,
  WEB_PATHS, WebAttachResponse, WebAccessResponse,
  assertSyncCategories,
  HUB_SAVESPHERE_AI_CAP_PATH, HUB_SAVESPHERE_AI_DISCLOSURE_PATH, HUB_SAVESPHERE_AI_LEDGER_PATH, HUB_SAVESPHERE_AI_PROVIDERS_PATH, HUB_SAVESPHERE_AI_SETTINGS_PATH, HUB_SAVESPHERE_AI_USAGE_PATH,
  saveSphereAiProviderKeyPath, saveSphereAiProviderModelsPath, saveSphereAiProviderPath, saveSphereItemDerivedPath, HUB_SAVESPHERE_AI_PROCESSING_CANCEL_PATH, HUB_SAVESPHERE_AI_PROCESSING_PATH, HUB_SAVESPHERE_AI_PROCESSING_PAUSE_PATH, HUB_SAVESPHERE_AI_PROCESSING_RESUME_PATH, SaveSphereAiCancelResponse, SaveSphereAiPauseResponse, SaveSphereAiProcessingStatus, SaveSphereItemDerivedResponse, SaveSphereAiCapResponse, SaveSphereAiDisclosureResponse, SaveSphereAiKeyResponse, SaveSphereAiLedgerResponse, SaveSphereAiProviderAddResponse, SaveSphereAiProvider, SaveSphereAiProviderModelsUpdate,
  SaveSphereAiProviderRemoveResponse, SaveSphereAiSettings, SaveSphereAiUsageResponse,
  SaveSphereAiCapRequest, SaveSphereAiKeyRequest, SaveSphereAiProviderCreate, SaveSphereAiSettingsUpdate, SaveSphereAiCancelRequest,
  HUB_SAVESPHERE_AI_EMBEDDINGS_DRIFT_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PREVIEW_PATH,
  SaveSphereEmbeddingsDriftReport, SaveSphereEmbeddingsRebuildPreview, SaveSphereEmbeddingsRebuildResponse, SaveSphereEmbeddingsStatus,
  HUB_SAVESPHERE_AI_TRANSCRIPTION_MODEL_INSTALL_PATH, HUB_SAVESPHERE_AI_TRANSCRIPTION_PATH, HUB_SAVESPHERE_AI_TRANSCRIPTION_SETTINGS_PATH, saveSphereItemTranscribePath, saveSphereItemTranscriptPath, SaveSphereItemTranscripts,
  SaveSphereTranscribeRequest, SaveSphereTranscribeResponse, SaveSphereTranscriptionModelRequest, SaveSphereTranscriptionStatus,
  saveSphereItemRecognizeCloudPath, saveSphereItemNeverCloudPath, SaveSphereRecognizeCloudRequest, SaveSphereRecognizeCloudResponse, SaveSphereNeverCloudRequest, SaveSphereNeverCloudResponse,
  SaveSphereEmbeddingsDriftRequest, SaveSphereEmbeddingsRebuildRequest, HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_INSTALL_PATH, SaveSphereEmbeddingModelStatus,
  HUB_SAVESPHERE_AI_PROPOSALS_PATH, saveSphereAiProposalAcceptPath, saveSphereAiProposalRejectPath, saveSphereItemProposalPath, saveSphereItemPinsPath, saveSphereItemPinPath, saveSphereItemOrganizePath, saveSphereItemNearDuplicatesPath,
  SaveSphereProposalsResponse, saveSphereAiProposalUndoPath, SaveSphereUndoProposalResponse, SaveSphereItemProposalResponse, SaveSphereAcceptProposalRequest, SaveSphereAcceptProposalResponse, SaveSphereRejectProposalRequest, SaveSphereRejectProposalResponse,
  SaveSpherePinsRequest, SaveSpherePinsResponse, SaveSphereOrganizeRequestResponse, SaveSphereNearDuplicatesResponse, SaveSphereProposalsQuery,
  HUB_SAVESPHERE_COPILOT_ASK_PATH, HUB_SAVESPHERE_COPILOT_PREVIEW_PATH, HUB_SAVESPHERE_COPILOT_THREADS_PATH, saveSphereCopilotThreadPath, SaveSphereCopilotAskResponse, SaveSphereCopilotPreviewResponse,
  SaveSphereCopilotThreadsResponse, SaveSphereCopilotThread, SaveSphereCopilotDeleteResponse,
  HUB_SAVESPHERE_SUMMARIES_PATH, HUB_SAVESPHERE_SUMMARIES_PREVIEW_PATH, saveSphereSummaryPath, saveSphereItemRelatedPath, SaveSphereSummarizeResponse, SaveSphereSummaryPreviewResponse, SaveSphereSummaryGetResponse,
  SaveSphereSummaryDeleteResponse, SaveSphereRelatedResponse,
  HUB_SAVESPHERE_NOTIFY_DIGEST_CONSENT_PATH, HUB_SAVESPHERE_NOTIFY_DIGEST_PATH, HUB_SAVESPHERE_NOTIFY_DIGEST_REVOKE_PATH, HUB_SAVESPHERE_NOTIFY_DIGEST_TEST_PATH,
  SaveSphereDigestConsentRequest, SaveSphereDigestConsentStart, SaveSphereDigestRevokeRequest, SaveSphereDigestRevokeResponse, SaveSphereDigestState, SaveSphereDigestTestResponse, SaveSphereDigestUpdate,
  HUB_SAVESPHERE_NOTIFY_EVENTS_PATH, HUB_SAVESPHERE_NOTIFY_PREFERENCES_PATH, HUB_SAVESPHERE_NOTIFY_TEST_PATH, SaveSphereNotifyClientEventRequest, SaveSphereNotifyClientEventResponse,
  SaveSphereNotifyPreferences, SaveSphereNotifyTestRequest, SaveSphereNotifyTestResponse,
  HUB_SAVESPHERE_RESURFACE_PATH, HUB_SAVESPHERE_RESURFACE_SETTINGS_PATH, saveSphereItemResurfacePath, SaveSphereResurfaceResponse, SaveSphereResurfaceSettings, SaveSphereResurfaceActionResponse,
} from '@dude-devtools/contracts/hub';
import type {
  SaveSphereCopilotAskRequest, SaveSphereCopilotPreviewRequest, SaveSphereSummaryTarget, SaveSphereResurfaceSettingsUpdate, SaveSphereResurfaceActionRequest, SaveSphereResurfaceQuery,
  SaveSphereCanvasCreateRequest, SaveSphereItemCreateRequest, SaveSphereItemUpdateRequest, SaveSphereItemListOptions, SaveSphereCollectionCreateRequest, SaveSphereCollectionUpdateRequest, SaveSphereCollectionReorderRequest,
  SaveSphereReplicaBudgetRequest, SaveSphereReplicaOpEnvelope, SaveSphereVaultFileBeginRequest, SaveSphereVaultItemCreateRequest, SaveSphereVaultItemUpdateRequest, SaveSphereVaultSearchRequest,
  SaveSphereLinkCreateRequest, SaveSphereAttachmentCreateRequest, SaveSphereBlobDisposition, SaveSphereSearchOptions, SaveSphereHistorySettingsRequest, SaveSphereLinkFetchSettingsRequest, SaveSphereArchiveSettingsRequest, SaveSphereInboxListOptions, SaveSphereInboxTriageRequest, SaveSphereInboxBulkTriageRequest, SaveSphereInboxSnoozeRequest, SaveSpherePurgePreviewRequest, SaveSpherePurgeRequest,
  SaveSphereExportPreviewRequest, SaveSphereExportRequest, SaveSphereImportPreviewRequest, SaveSphereImportRequest, SaveSphereImportStageRequest,
  SaveSphereTypeCreateRequest, SaveSphereTypeUpdateRequest, SaveSphereTypeReorderRequest, SaveSphereTypeMovePreviewRequest, SaveSphereTypeMoveRequest, SaveSpherePropertyCreateRequest, SaveSpherePropertyUpdateRequest,
  SaveSpherePropertyReorderRequest, SaveSpherePropertyKindChangePreviewRequest, SaveSpherePropertyKindChangeRequest, SaveSpherePropertyBulkSetPreviewRequest, SaveSphereItemPropertiesPatchRequest, SaveSphereItemPropertyPutRequest,
  SaveSphereViewCreateRequest, SaveSphereViewUpdateRequest, SaveSphereViewReorderRequest, SaveSphereViewEvaluateRequest, SaveSphereQueryRequest,
  SaveSphereSavedSearchCreateRequest, SaveSphereSavedSearchUpdateRequest, SaveSphereSavedSearchReorderRequest, SaveSphereSavedSearchEvaluateRequest, SaveSphereSmartCollectionCreateRequest,
  SaveSphereSmartCollectionFreezeRequest, SaveSphereSmartCollectionFreezeUndoRequest, SaveSphereTaskCompleteRequest, SaveSphereTaskCompleteUndoRequest, SaveSphereTaskSkipRequest, SaveSphereTaskSkipUndoRequest,
  SaveSphereReminderCreateRequest, SaveSphereReminderUpdateRequest, SaveSphereRemindersQuery, SaveSphereRemindersRescheduleRequest, SaveSphereReminderSettingsUpdate, SaveSphereJournalOpenRequest,
  SaveSphereDeckExportFormat, SaveSphereCardReviewRequest, SaveSphereCardReviewUndoRequest, SaveSphereCardsMakeConfirmRequest, SaveSphereCardsMakeRequest, SaveSphereCardsResetConfirmRequest, SaveSphereCardsResetRequest, SaveSphereCardsResetUndoRequest, SaveSphereSrsSettingsUpdate,
  MailCfAuthVerdict, StandbyObjectPrefix, IngestTokenCreateRequest, UploadCreateRequest, SaveSphereCaptureEnvelope, ProtocolCompatibility, MarkNotificationsReadRequest, BootstrapRequest, EnrollRequest, DeviceSelfUpdate, PairingCodeRequest, SyncOp, SyncStateReport, SyncCategory, WebAttachRequest,
} from '@dude-devtools/contracts/hub';
import {
  SaveSphereSharingState, SaveSphereSharingPauseResponse, SaveSphereSharesResponse, SaveSphereShare, SaveSphereShareCandidatesResponse, SaveSphereSharePresetsResponse, SaveSphereSharePreset, SaveSphereGuestsResponse, SaveSphereGuestInviteCreateResponse, SaveSphereGuestInviteRevokeResponse, SaveSphereGuestRevokeResponse, SaveSphereGuestSessionsResponse, SaveSphereGuestSessionsRevokeResponse, HUB_SAVESPHERE_SHARING_PATH, HUB_SAVESPHERE_SHARING_PAUSE_PATH, HUB_SAVESPHERE_TREAT_AS_MINE_PATH, SaveSphereTreatAsMineRequest, HUB_SAVESPHERE_SHARING_OVERVIEW_PATH, HUB_SAVESPHERE_SHARE_MARKS_PATH, HUB_SAVESPHERE_INVITE_MAIL_PATH, SaveSphereInviteMailState, SaveSphereShareOverviewResponse, SaveSphereShareMarksRequest, SaveSphereShareMarksResponse, HUB_SAVESPHERE_SHARES_PATH, HUB_SAVESPHERE_SHARE_CANDIDATES_PATH, HUB_SAVESPHERE_SHARE_PRESETS_PATH, HUB_SAVESPHERE_GUESTS_PATH, HUB_SAVESPHERE_GUEST_INVITES_PATH, saveSphereSharePath, saveSphereShareRevokePath, saveSphereShareMembersPath, saveSphereShareMemberPath, saveSphereShareItemsPath, saveSphereShareItemPath, saveSphereSharePresetPath, saveSphereGuestInviteRevokePath, saveSphereGuestRevokePath, saveSphereGuestSessionsPath, saveSphereGuestSessionsRevokePath, saveSphereGuestSessionPath,
  SaveSphereCommentThreadsResponse, SaveSphereCommentThreadResponse, SaveSphereCommentDeleteResponse, type SaveSphereCommentCreateRequest, guestCommentThreadsPath, guestCommentRepliesPath, guestCommentResolvePath, guestCommentReopenPath, guestCommentPath,
  saveSphereCommentThreadsPath, saveSphereCommentRepliesPath, saveSphereCommentResolvePath, saveSphereCommentReopenPath, saveSphereCommentPath,
  SaveSpherePublicLink, SaveSpherePublicLinksResponse, SaveSpherePublicLinkCreateResponse, SaveSpherePublicLinkAccessResponse, HUB_SAVESPHERE_PUBLIC_LINKS_PATH, saveSpherePublicLinkPath, saveSpherePublicLinkRevokePath,
  saveSpherePublicLinkAccessPath, PublicLinkOpenResponse, PublicLinkVisit, HUB_PUBLIC_PATHS, publicLinkVisitPath, PublicLinkShareResponse, PublicLinkItemsResponse, PublicLinkItemResponse, PublicLinkAttachmentsResponse, publicLinkSharePath, publicLinkItemsPath, publicLinkItemPath, publicLinkDocumentPath, publicLinkAttachmentsPath, publicLinkAttachmentPath, HUB_SAVESPHERE_PUBLIC_LINK_CANDIDATES_PATH,
} from '@dude-devtools/contracts/hub';
import type {
  SaveSpherePublicLinkListQuery, SaveSpherePublicLinkCreateRequest, SaveSpherePublicLinkUpdateRequest,
  SaveSphereSharingSettingsUpdate, SaveSphereShareListQuery, SaveSphereShareCreateRequest, SaveSphereShareUpdateRequest, SaveSphereShareCandidatesRequest, SaveSphereGuestItemsQuery, SaveSphereGuestItemCreateRequest, SaveSphereGuestMoveRequest, SaveSphereGuestPropertyUpdateRequest, SaveSphereGuestTaskUpdateRequest, SaveSphereSharePresetCreateRequest, SaveSphereSharePresetUpdateRequest, SaveSphereGuestInviteCreateRequest, SaveSphereInviteMailUpdate,
} from '@dude-devtools/contracts/hub';
import { HUB_PHONE_OWNER_PATHS, PhoneOwnerSignInResponse, PhoneOwnerStepUpResponse, PhoneOwnerTokenResponse, PhoneSignInListResponse } from '@dude-devtools/contracts/hub';
import type { PhoneOwnerSignInRequest } from '@dude-devtools/contracts/hub';
import type { HubRequest, HubResponse, HubTransport } from './transport.js';
import { HubApiError, HubProtocolError } from './errors.js';

export interface HubClientOptions {
  clientProtocol: number;
  minHubProtocol: number;
}

/** A bearer token (device `ddt_` or owner `dob_`), sent as the Authorization header. */
export type Bearer = string | undefined;

/** PD-102: a client that handles the `merged` push result declares it; one that omits `accept` is answered `conflict` as before. */
export interface SyncPushOptions {
  accept?: readonly 'merged'[];
}

/** One piece of a standby object: `bytes` covers `start`..`end` (inclusive) of an object of `size` bytes. */
export interface StandbyObjectPiece {
  status: 200 | 206;
  bytes: Uint8Array;
  start: number;
  end: number;
  size: number;
}

/** One piece of a SaveSphere blob: `bytes` covers `start`..`end` (inclusive) of a blob of `size` bytes. */
export type SaveSphereBlobPiece = StandbyObjectPiece;

const headerOf = (headers: Record<string, string>, name: string): string | undefined => {
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === name) return value;
  return undefined;
};

const pushBody = (ops: readonly SyncOp[], options: SyncPushOptions | undefined): { ops: readonly SyncOp[]; accept?: readonly 'merged'[] } =>
  options?.accept && options.accept.length > 0 ? { ops, accept: options.accept } : { ops };

export interface HubClient {
  hello(): Promise<HelloResponse>;
  compatibility(hello: Pick<HelloResponse, 'protocolVersion' | 'minClientProtocol'>): ProtocolCompatibility;
  bootstrap(body: BootstrapRequest): Promise<BootstrapResponse>;
  tlsCertificates(): Promise<TlsCertificatesResponse>;

  // Browser cookie session. The browser stores the cookie and the transport adds `X-DUDE-CSRF`; the client handles neither.
  signIn(password: string): Promise<SignInResponse>;
  currentSession(): Promise<CurrentSessionResponse>;
  recover(recoveryCode: string, newPassword: string): Promise<SignInResponse>;
  ownerReset(resetToken: string, newPassword: string): Promise<OwnerResetResponse>;

  // Device (no credential, or a device token as `auth`).
  enroll(body: EnrollRequest): Promise<EnrollResponse>;
  deviceChallenge(deviceId: string): Promise<DeviceChallengeResponse>;
  deviceToken(body: { deviceId: string; nonce: string; signature: string }): Promise<DeviceTokenResponse>;
  deviceSelf(auth: Bearer): Promise<DeviceInfo>;
  updateDeviceSelf(auth: Bearer, body: DeviceSelfUpdate): Promise<DeviceInfo>;
  unenrollSelf(auth: Bearer): Promise<OkResponse>;
  /** Device token required: a 60 s nonce for device-assisted owner recovery (recovery-trusted desktop only). */
  deviceRecoveryChallenge(auth: Bearer): Promise<DeviceRecoveryChallengeResponse>;
  /** Device token required: signed nonce plus the new owner password. Revokes every owner session. */
  deviceRecover(auth: Bearer, body: { nonce: string; signature: string; newPassword: string }): Promise<OkResponse>;
  /** Device token required: exchanges the owner password for an owner bearer session. */
  ownerBearer(auth: Bearer, password: string): Promise<OwnerBearerResponse>;

  // Android owner sign-in (PD-283).
  /** Device token required: the password mints a 15-minute owner token, and with `persist` the 30-day credential. */
  phoneOwnerSignIn(auth: Bearer, body: PhoneOwnerSignInRequest): Promise<PhoneOwnerSignInResponse>;
  /** Device token required: exchanges the stored credential for a 15-minute owner token. */
  phoneOwnerToken(auth: Bearer, secret: string): Promise<PhoneOwnerTokenResponse>;
  /** Phone owner token (`dpt_`) required: a password entry gives this token 5 minutes of step-up. */
  phoneOwnerStepUp(auth: Bearer, password: string): Promise<PhoneOwnerStepUpResponse>;
  /** Device token required: forgets this phone's owner sign-in. */
  phoneOwnerSignOut(auth: Bearer): Promise<OkResponse>;
  /** Owner: the signed-in phones. */
  listPhoneSignIns(auth: Bearer): Promise<PhoneSignInListResponse>;
  revokePhoneSignIn(auth: Bearer, credentialId: string): Promise<OkResponse>;

  // Owner (owner bearer as `auth`).
  /** Ends the current session: cookie (omit `auth`) or owner bearer. */
  signOut(auth?: Bearer): Promise<OkResponse>;
  listDevices(auth: Bearer): Promise<DeviceListResponse>;
  createPairingCode(auth: Bearer, body?: PairingCodeRequest): Promise<PairingCodeResponse>;
  renameDevice(auth: Bearer, deviceId: string, displayName: string): Promise<DeviceInfo>;
  revokeDevicePreview(auth: Bearer, deviceId: string): Promise<ConfirmPreview>;
  revokeDevice(auth: Bearer, deviceId: string, confirmToken: string): Promise<OkResponse>;
  setRecoveryTrust(auth: Bearer, deviceId: string, password: string, trusted: boolean): Promise<DeviceInfo>;
  listSessions(auth: Bearer): Promise<SessionListResponse>;
  revokeSession(auth: Bearer, sessionId: string): Promise<OkResponse>;
  revokeAllPreview(auth: Bearer): Promise<ConfirmPreview>;
  revokeAll(auth: Bearer, confirmToken: string): Promise<OkResponse>;
  listAudit(auth: Bearer, query?: { beforeSeq?: number; limit?: number }): Promise<AuditListResponse>;
  diagnostics(auth: Bearer): Promise<HubDiagnosticsReport>;
  /** Backup read model (owner session): authority epoch and state, the last backup, the schedule and how many devices await re-pairing. */
  backupStatus(auth: Bearer): Promise<BackupStatusResponse>;
  /** Hub-observed external reachability (owner session or device token): the Hub reports what it saw of THIS request's source. */
  reachabilityEcho(auth: Bearer): Promise<ReachabilityEchoResponse>;
  /** Security-relevant audit events of the last 30 days with the unseen count (owner session). */
  listSecurityAlerts(auth: Bearer): Promise<SecurityAlertsResponse>;
  markSecurityAlertsSeen(auth: Bearer, upToSeq: number): Promise<OkResponse>;
  /** Owner: every online registry row with its opted-in activity (PD-108). */
  presence(auth: Bearer): Promise<PresenceResponse>;
  /** Owner: read-only status of the Hub's background jobs (PD-112). */
  listJobs(auth: Bearer): Promise<HubJobsResponse>;
  /** Owner: read-only counts of the durable job queue and its recent failures (PD-147); no payloads, no way to enqueue or run work. */
  queueStatus(auth: Bearer): Promise<HubQueueStatusResponse>;
  /** Owner: read-only per-component SaveSphere provisioning status with copyable commands (PD-153); provisioning itself is the elevated `dude-devtools-hub provision` command, never a route. */
  provisioningStatus(auth: Bearer): Promise<HubProvisioningResponse>;
  /** Owner: read-only status of the managed Cloudflare Tunnel (PD-142, PD-143): state, hostname, the Cloudflare dashboard values, a bounded redacted log tail and the edge-TLS disclosure. Turning it on or off is the elevated `dude-devtools-hub network tunnel` command, never a route, and the connector token is never returned. */
  tunnelStatus(auth: Bearer): Promise<HubTunnelStatusResponse>;
  /**
   * Notifications (PD-109): owner session, or a device token whose desktop holds the notification-reader grant (PD-110; any other device token is 403).
   * Dismissed ones are listed only with `includeDismissed`. Marking read and dismissing are not audited.
   */
  listNotifications(auth: Bearer, options?: { includeDismissed?: boolean }): Promise<HubNotificationsResponse>;
  markNotificationsRead(auth: Bearer, target: MarkNotificationsReadRequest): Promise<OkResponse>;
  dismissNotification(auth: Bearer, id: string): Promise<OkResponse>;
  /** Owner with step-up: grants or revokes a desktop's notification-reader grant (400 for a browser row, 409 for an ended device). */
  setNotificationsAccess(auth: Bearer, deviceId: string, enabled: boolean): Promise<DeviceInfo>;
  /**
   * Markdown Workspace rooms on the Hub (PD-104): owner session or a device token (a device may host and join rooms). Rooms live in Hub
   * memory only; at most 8 at once (creating a ninth is HTTP 409). `keepCollabRoom` persists a room as a `markdown-doc` record and is
   * refused (403) unless the Markdown documents category is on for the caller.
   */
  listCollabRooms(auth: Bearer): Promise<CollabRoomsResponse>;
  createCollabRoom(auth: Bearer, name: string): Promise<CollabRoom>;
  keepCollabRoom(auth: Bearer, roomId: string, title: string): Promise<KeepCollabRoomResponse>;
  /** Kept Markdown documents (PD-104): owner session or a device token, both refused (403) unless the Markdown documents category is on for the caller. */
  listCollabDocuments(auth: Bearer): Promise<CollabDocumentsResponse>;
  /** Tombstones a kept document (404 when it does not exist or is already deleted); audited. */
  deleteCollabDocument(auth: Bearer, id: string): Promise<OkResponse>;
  /**
   * Document history (PD-105) of a persisted collaborative document (`kind:id`, never a room): owner session or a device token, each
   * refused (403) unless the document's sync category is on for the caller. Lists newest first; a snapshot preview carries the record
   * payload it holds. A restore snapshots the current state first, is applied as a forward edit and is audited (404 for an unknown snapshot).
   */
  listCollabHistory(auth: Bearer, doc: string): Promise<CollabHistoryResponse>;
  getCollabSnapshot(auth: Bearer, snapshotId: string): Promise<CollabSnapshotResponse>;
  restoreCollabSnapshot(auth: Bearer, snapshotId: string): Promise<CollabRestoreResponse>;
  recoveryCodesPreview(auth: Bearer): Promise<ConfirmPreview>;
  regenerateRecoveryCodes(auth: Bearer, confirmToken: string): Promise<RecoveryCodesResponse>;
  changePassword(auth: Bearer, currentPassword: string, newPassword: string): Promise<ChangePasswordResponse>;
  stepUp(auth: Bearer, password: string): Promise<StepUpResponse>;

  /**
   * Google sign-in (32-SS1, Milestone 842, PD-121, PD-145). `oidcStatus` and `oidcStart` need no credential: the status says whether to offer
   * Google, the start returns the authorization URL a browser navigates to (a failure is HTTP 503 code `oidc-unavailable`, and the password
   * still works). The provider's redirect back is a browser navigation to the Hub's callback route, never a client call.
   */
  oidcStatus(): Promise<OidcStatusResponse>;
  oidcStart(returnTo?: string): Promise<OidcStartResponse>;
  /** Owner COOKIE session plus step-up (the browser): leg one of linking another Google account; returns the authorization URL. */
  oidcLinkStart(returnTo?: string): Promise<OidcStartResponse>;
  /** Owner COOKIE session plus step-up: leg two, with the one-time `linkToken` the callback put in the return URL; binds the verified `sub`. 409 when already linked. */
  oidcLinkComplete(linkToken: string): Promise<OidcLinkCompleteResponse>;
  /** Owner (cookie: omit `auth`; or bearer): the linked Google accounts (display address and times; never the subject). */
  listOidcAccounts(auth: Bearer): Promise<OidcAccountsResponse>;
  /** Owner plus step-up: step one of an unlink; changes nothing, returns the single-use token and the consequence class. 409 for the last account. */
  unlinkOidcPreview(auth: Bearer, accountId: string): Promise<OidcUnlinkPreview>;
  unlinkOidc(auth: Bearer, accountId: string, confirmToken: string): Promise<OkResponse>;

  /**
   * Guests (32-SS6, Milestone 1055, PD-269, PD-270): the guest app's own calls, never the owner's. `guestInviteStart` (the one-time invite token, sent in the body) and `guestSignInStart` need no
   * credential and return the authorization URL the browser navigates to (403 while sharing is off or paused, 503 `oidc-unavailable` when Google cannot serve it). `guestSession` and `guestSignOut`
   * use the guest session cookie the browser holds; the transport adds the `x-dude-csrf` value `guestSession` returned. No bearer is ever sent.
   */
  guestInviteStart(inviteToken: string): Promise<GuestStartResponse>;
  guestSignInStart(): Promise<GuestStartResponse>;
  guestSession(): Promise<GuestSessionResponse>;
  guestSignOut(): Promise<OkResponse>;
  /** The guest's read model (Milestone 1056), with the same cookie: metadata only. Anything not shared with this guest is 404. */
  guestShares(): Promise<SaveSphereGuestSharesResponse>;
  guestShare(shareId: string): Promise<SaveSphereGuestShareResponse>;
  guestShareItems(shareId: string, query?: { notebookId?: string; cursor?: string; limit?: number }): Promise<SaveSphereGuestItemsResponse>;
  guestItem(itemId: string): Promise<SaveSphereGuestItemResponse>;
  /** The state of a shared item's document: its body or canvas, or with `docId` one PDF annotation layer. */
  guestItemDocument(itemId: string, docId?: string): Promise<SaveSphereGuestDocumentResponse>;
  /**
   * Guest content (Milestone 1058), same cookie. A missing capability answers like a missing item (404). `guestSearch` matches only what this guest may read; `guestAttachment` views a file with
   * `disposition: 'inline'` (read is enough for an image, PDF, audio or video) and needs a transport honouring `HubRequest.responseType: 'bytes'`, as do the two exports (a `.tar.gz`); a version's state is read only and is never applied to the live document.
   */
  guestSearch(query: { q: string; shareId?: string; cursor?: string; limit?: number }): Promise<SaveSphereGuestSearchResponse>;
  guestAttachments(itemId: string): Promise<SaveSphereGuestAttachmentsResponse>;
  guestAttachment(itemId: string, attachmentId: string, options?: { range?: { start: number; end?: number }; disposition?: SaveSphereBlobDisposition }): Promise<SaveSphereBlobPiece>;
  guestExportItem(itemId: string): Promise<{ bytes: Uint8Array; fileName: string }>;
  guestExportShare(shareId: string): Promise<{ bytes: Uint8Array; fileName: string }>;
  guestHistory(itemId: string, query?: { cursor?: string; limit?: number }): Promise<SaveSphereGuestHistoryResponse>;
  guestHistoryVersion(itemId: string, versionId: string): Promise<SaveSphereGuestVersionResponse>;
  /**
   * Guest writes (Milestone 1069), same cookie and CSRF. Each needs its capability; without it the answer is a 404. A delete (`guestTrashItem`) of an item also filed outside the share only takes it out of the
   * share. `guestUploads(client)` (`./upload-file.ts`) runs `uploadFileResumable` over the guest's own upload routes; `guestAddAttachment` then adopts the completed upload.
   */
  guestCreateItem(notebookId: string, body: SaveSphereGuestItemCreateRequest): Promise<SaveSphereGuestItemWriteResponse>;
  guestCreateNotebook(parentNotebookId: string, name: string): Promise<SaveSphereGuestNotebookWriteResponse>;
  guestRenameNotebook(notebookId: string, name: string): Promise<SaveSphereGuestNotebookWriteResponse>;
  guestRenameItem(itemId: string, title: string): Promise<SaveSphereGuestItemWriteResponse>;
  guestTrashItem(itemId: string): Promise<OkResponse>;
  guestRestoreItem(itemId: string): Promise<OkResponse>;
  guestShareTrash(shareId: string, query?: { cursor?: string; limit?: number }): Promise<SaveSphereGuestItemsResponse>;
  guestMoveItem(itemId: string, body: SaveSphereGuestMoveRequest): Promise<OkResponse>;
  guestAddTag(itemId: string, name: string): Promise<SaveSphereGuestTagsResponse>;
  guestRemoveTag(itemId: string, name: string): Promise<SaveSphereGuestTagsResponse>;
  /** Task work (Milestone 1070, `tasks`): status other than `done`, due and priority; completing is its own call, so recurrence applies. */
  guestUpdateTask(itemId: string, body: SaveSphereGuestTaskUpdateRequest): Promise<SaveSphereGuestTaskWriteResponse>;
  guestCompleteTask(itemId: string): Promise<SaveSphereGuestTaskWriteResponse>;
  // 32-SS6 (Milestone 1073): comments, for the signed-in guest and for the owner.
  guestCommentThreads(itemId: string): Promise<SaveSphereCommentThreadsResponse>;
  guestCreateCommentThread(itemId: string, body: SaveSphereCommentCreateRequest): Promise<SaveSphereCommentThreadResponse>;
  guestReplyToCommentThread(itemId: string, threadId: string, text: string): Promise<SaveSphereCommentThreadResponse>;
  guestResolveCommentThread(itemId: string, threadId: string, resolved: boolean): Promise<SaveSphereCommentThreadResponse>;
  guestEditComment(itemId: string, commentId: string, text: string): Promise<SaveSphereCommentThreadResponse>;
  guestDeleteComment(itemId: string, commentId: string): Promise<SaveSphereCommentDeleteResponse>;
  saveSphereCommentThreads(auth: Bearer, itemId: string): Promise<SaveSphereCommentThreadsResponse>;
  saveSphereCreateCommentThread(auth: Bearer, itemId: string, body: SaveSphereCommentCreateRequest): Promise<SaveSphereCommentThreadResponse>;
  saveSphereReplyToCommentThread(auth: Bearer, itemId: string, threadId: string, text: string): Promise<SaveSphereCommentThreadResponse>;
  saveSphereResolveCommentThread(auth: Bearer, itemId: string, threadId: string, resolved: boolean): Promise<SaveSphereCommentThreadResponse>;
  saveSphereEditComment(auth: Bearer, itemId: string, commentId: string, text: string): Promise<SaveSphereCommentThreadResponse>;
  saveSphereDeleteComment(auth: Bearer, itemId: string, commentId: string): Promise<SaveSphereCommentDeleteResponse>;
  guestItemProperties(itemId: string): Promise<SaveSphereGuestEditablePropertiesResponse>;
  guestSetItemProperty(itemId: string, body: SaveSphereGuestPropertyUpdateRequest): Promise<SaveSphereGuestPropertyResponse>;
  guestAddAttachment(itemId: string, uploadId: string): Promise<SaveSphereGuestAttachResponse>;
  /** Gets or registers a shared PDF's annotation layer (Milestone 1071); needs `edit`. */
  guestEnsureAnnotationLayer(itemId: string, attachmentId: string): Promise<SaveSphereGuestAnnotationLayerResponse>;
  guestCreateUpload(body: UploadCreateRequest): Promise<UploadSession>;
  guestUploadStatus(uploadId: string): Promise<UploadSession>;
  guestPutUploadChunk(uploadId: string, index: number, bytes: Uint8Array, options?: { sha256?: string }): Promise<UploadChunkResponse>;
  guestCompleteUpload(uploadId: string): Promise<UploadCompleteResponse | UploadSession>;
  guestAbortUpload(uploadId: string): Promise<OkResponse>;
  /**
   * The OWNER's sharing calls (32-SS6, Milestone 1059, PD-269 to PD-273, PD-279), owner cookie or bearer. Only `saveSphereInviteGuest` needs step-up: the password entered within the last 5 minutes on every
   * session kind (`stepUp`, else 403 `step-up-required`). Its `link` carries the one-time token and is answered only there. Revocations take effect on the guest's next request.
   */
  saveSphereSharingState(auth: Bearer): Promise<SaveSphereSharingState>;
  /**
   * The OWNER's public links (Milestone 1061, PD-277). Only `saveSphereCreatePublicLink` needs step-up (as for an invite); its `path` and `url` carry the token in the fragment and are answered only there.
   * Revoking takes effect on a visitor's next request.
   */
  /** The linked items one step away from a proposed link target, for the owner to tick. */
  saveSpherePublicLinkCandidates(auth: Bearer, body: SaveSphereShareCandidatesRequest): Promise<SaveSphereShareCandidatesResponse>;
  saveSphereListPublicLinks(auth: Bearer, query?: SaveSpherePublicLinkListQuery): Promise<SaveSpherePublicLinksResponse>;
  saveSphereGetPublicLink(auth: Bearer, linkId: string): Promise<SaveSpherePublicLink>;
  saveSphereCreatePublicLink(auth: Bearer, body: SaveSpherePublicLinkCreateRequest): Promise<SaveSpherePublicLinkCreateResponse>;
  saveSphereUpdatePublicLink(auth: Bearer, linkId: string, body: SaveSpherePublicLinkUpdateRequest): Promise<SaveSpherePublicLink>;
  saveSphereRevokePublicLink(auth: Bearer, linkId: string): Promise<SaveSpherePublicLink>;
  saveSpherePublicLinkAccess(auth: Bearer, linkId: string): Promise<SaveSpherePublicLinkAccessResponse>;
  /** A visitor's calls (no credential): the token from the link's fragment, in the body; the visit is a cookie the browser holds. */
  publicLinkOpen(token: string, password?: string): Promise<PublicLinkOpenResponse>;
  publicLinkVisit(linkId: string): Promise<PublicLinkVisit>;
  /** What the visit cookie reads of that link (Milestone 1062). Anything the link does not reach is 404. */
  publicLinkShare(linkId: string): Promise<PublicLinkShareResponse>;
  publicLinkItems(linkId: string, query?: SaveSphereGuestItemsQuery): Promise<PublicLinkItemsResponse>;
  publicLinkItem(linkId: string, itemId: string): Promise<PublicLinkItemResponse>;
  publicLinkDocument(linkId: string, itemId: string, docId?: string): Promise<SaveSphereGuestDocumentResponse>;
  publicLinkAttachments(linkId: string, itemId: string): Promise<PublicLinkAttachmentsResponse>;
  publicLinkAttachment(linkId: string, itemId: string, attachmentId: string, options?: { range?: { start: number; end?: number }; disposition?: SaveSphereBlobDisposition }): Promise<SaveSphereBlobPiece>;
  saveSphereUpdateSharingSettings(auth: Bearer, body: SaveSphereSharingSettingsUpdate): Promise<SaveSphereSharingState>;
  saveSphereSetSharingPaused(auth: Bearer, paused: boolean): Promise<SaveSphereSharingPauseResponse>;
  saveSphereTreatAsMine(auth: Bearer, body: SaveSphereTreatAsMineRequest): Promise<OkResponse>;
  /** What is shared now (targets, notebooks) and the names guests wrote. */
  saveSphereShareOverview(auth: Bearer): Promise<SaveSphereShareOverviewResponse>;
  /** Which of these items are shared, guest-created or guest-written. */
  saveSphereShareMarks(auth: Bearer, body: SaveSphereShareMarksRequest): Promise<SaveSphereShareMarksResponse>;
  /** Which account may email guest invites, and which could (PD-269). */
  saveSphereInviteMail(auth: Bearer): Promise<SaveSphereInviteMailState>;
  /** An account id allows it (step-up); null withdraws it. */
  saveSphereSetInviteMail(auth: Bearer, body: SaveSphereInviteMailUpdate): Promise<SaveSphereInviteMailState>;
  saveSphereListShares(auth: Bearer, query?: SaveSphereShareListQuery): Promise<SaveSphereSharesResponse>;
  saveSphereGetShare(auth: Bearer, shareId: string): Promise<SaveSphereShare>;
  saveSphereCreateShare(auth: Bearer, body: SaveSphereShareCreateRequest): Promise<SaveSphereShare>;
  saveSphereUpdateShare(auth: Bearer, shareId: string, body: SaveSphereShareUpdateRequest): Promise<SaveSphereShare>;
  saveSphereRevokeShare(auth: Bearer, shareId: string): Promise<SaveSphereShare>;
  saveSphereShareCandidates(auth: Bearer, body: SaveSphereShareCandidatesRequest): Promise<SaveSphereShareCandidatesResponse>;
  saveSphereAddShareMembers(auth: Bearer, shareId: string, guestIds: string[]): Promise<SaveSphereShare>;
  saveSphereRemoveShareMember(auth: Bearer, shareId: string, guestId: string): Promise<SaveSphereShare>;
  saveSphereAddShareItems(auth: Bearer, shareId: string, itemIds: string[]): Promise<SaveSphereShare>;
  saveSphereRemoveShareItem(auth: Bearer, shareId: string, itemId: string): Promise<SaveSphereShare>;
  saveSphereListSharePresets(auth: Bearer): Promise<SaveSphereSharePresetsResponse>;
  saveSphereCreateSharePreset(auth: Bearer, body: SaveSphereSharePresetCreateRequest): Promise<SaveSphereSharePreset>;
  saveSphereUpdateSharePreset(auth: Bearer, presetId: string, body: SaveSphereSharePresetUpdateRequest): Promise<SaveSphereSharePreset>;
  saveSphereDeleteSharePreset(auth: Bearer, presetId: string): Promise<OkResponse>;
  saveSphereListGuests(auth: Bearer): Promise<SaveSphereGuestsResponse>;
  saveSphereInviteGuest(auth: Bearer, body: SaveSphereGuestInviteCreateRequest): Promise<SaveSphereGuestInviteCreateResponse>;
  saveSphereRevokeGuestInvite(auth: Bearer, inviteId: string): Promise<SaveSphereGuestInviteRevokeResponse>;
  saveSphereRevokeGuest(auth: Bearer, guestId: string): Promise<SaveSphereGuestRevokeResponse>;
  saveSphereListGuestSessions(auth: Bearer, guestId: string): Promise<SaveSphereGuestSessionsResponse>;
  saveSphereRevokeGuestSessions(auth: Bearer, guestId: string): Promise<SaveSphereGuestSessionsRevokeResponse>;
  saveSphereRevokeGuestSession(auth: Bearer, guestId: string, sessionId: string): Promise<SaveSphereGuestSessionsRevokeResponse>;

  /**
   * Ingest tokens (32-SS1, Milestone 843, PD-119, PD-149). The management methods are the OWNER (cookie: omit `auth`; or an owner bearer) and the
   * create and revoke steps need step-up; `createIngestToken` returns the secret exactly once (store it at once, it cannot be read again), and a
   * revoke is two-step like every destructive Hub action. `ingestPing` is the one token-only call: `token` is the `dit_` secret, sent as the bearer,
   * and no other credential is accepted on `/api/v1/ingest/*` (an owner or device credential there is HTTP 401; so is an ingest token anywhere else).
   */
  listIngestTokens(auth: Bearer): Promise<IngestTokenListResponse>;
  createIngestToken(auth: Bearer, body: IngestTokenCreateRequest): Promise<IngestTokenCreateResponse>;
  revokeIngestTokenPreview(auth: Bearer, id: string): Promise<IngestTokenRevokePreview>;
  revokeIngestToken(auth: Bearer, id: string, confirmToken: string): Promise<OkResponse>;
  ingestPing(token: string): Promise<IngestPingResponse>;

  /**
   * Resumable chunked uploads into the Hub's blob store (32-SS1, Milestone 845, PD-118, PD-148). Owner credential (cookie: omit `auth`; or an owner
   * bearer), or from Milestone 895 (PD-184) a device token whose device has turned the SaveSphere category on (403 `category-disabled` otherwise); an ingest token is 401
   * (it has its own `ingestCreateUpload` family below). An upload can be used only by the principal that created it (another one is a 404). `createUpload` negotiates the chunk size (8 MiB by default) and returns the session;
   * `putUploadChunk` sends ONE chunk as raw bytes (`bytes` must be exactly the session's chunk size, or the remainder for the last chunk; it is idempotent by
   * index, so retry freely; `sha256` is the lower-case hex hash of `bytes`, which the Hub verifies); `uploadStatus` is the resume point;
   * `completeUpload` assembles and answers the blob identity (state `complete`), or the session (state `completing`) when a long assembly is still running:
   * call it again or poll the status. `abortUpload` is a single audited step that only removes the session's own staged bytes. Most callers want
   * `uploadFileResumable` (`./upload-file.ts`), which does all of this. A `HubTransport` must support `HubRequest.rawBody`; the mobile bridge does so for file ranges only (Milestone 902: the body is an empty marker `Uint8Array` that names a private file range, and bytes never cross the bridge).
   */
  createUpload(auth: Bearer, body: UploadCreateRequest): Promise<UploadSession>;
  /** The owner's unfinished upload sessions (owner cookie or bearer only). */
  listOpenUploads(auth: Bearer): Promise<UploadOpenSessionsResponse>;
  uploadStatus(auth: Bearer, uploadId: string): Promise<UploadSession>;
  putUploadChunk(auth: Bearer, uploadId: string, index: number, bytes: Uint8Array, options?: { sha256?: string }): Promise<UploadChunkResponse>;
  completeUpload(auth: Bearer, uploadId: string): Promise<UploadCompleteResponse | UploadSession>;
  abortUpload(auth: Bearer, uploadId: string): Promise<OkResponse>;

  /**
   * Capture (32-SS3, Milestone 895, PD-184, PD-189). `saveSphereCapture` is the owner (cookie: omit `auth`; or an owner bearer) or a DEVICE token whose device has turned the
   * SaveSphere category on (403 `category-disabled` otherwise): the first post of an idempotency key answers 201, a replay of it 200 with `duplicate: true`, both the same
   * `{ itemId, key, channel, outcome, duplicate }`, so a client treats any 2xx as done and keeps its key across retries. `files` name COMPLETED uploads of the same principal.
   * The `ingest*` methods are the token-only family: `token` is the `dit_` secret, sent as the bearer, holding `ingest:capture` (`ingestCapture`, channel `ingest`) or
   * `ingest:upload` (the five upload calls, the same contract as `createUpload` and its siblings, at `/api/v1/ingest/uploads`); `uploadFileResumable` runs over them through
   * `ingestUploads(client)`. `getIngestOrigins` and `setIngestOrigins` are the OWNER's allowlist of exact browser-extension origins that may call the ingest routes (the
   * set needs step-up and replaces the list).
   */
  saveSphereCapture(auth: Bearer, envelope: SaveSphereCaptureEnvelope): Promise<SaveSphereCaptureResponse>;
  ingestCapture(token: string, envelope: SaveSphereCaptureEnvelope): Promise<SaveSphereCaptureResponse>;
  ingestCreateUpload(token: string, body: UploadCreateRequest): Promise<UploadSession>;
  ingestUploadStatus(token: string, uploadId: string): Promise<UploadSession>;
  ingestPutUploadChunk(token: string, uploadId: string, index: number, bytes: Uint8Array, options?: { sha256?: string }): Promise<UploadChunkResponse>;
  ingestCompleteUpload(token: string, uploadId: string): Promise<UploadCompleteResponse | UploadSession>;
  ingestAbortUpload(token: string, uploadId: string): Promise<OkResponse>;
  getIngestOrigins(auth: Bearer): Promise<IngestOriginsResponse>;
  setIngestOrigins(auth: Bearer, origins: readonly string[]): Promise<IngestOriginsResponse>;

  /**
   * Warm standby pull (32-SS1, Milestone 849, PD-151). Device token only (`auth` = the `ddt_` token), and only while the owner's standby grant
   * for this device is in force (else `HubApiError` 403 `forbidden`). The bytes are the Hub's stored, ENCRYPTED backup repository objects.
   * `getStandbyObject` fetches one bounded piece (`range`, inclusive; omit `end` for the rest of the object, omit `range` for the whole object);
   * a puller asks for pieces of at most a few MiB so its memory stays bounded, mirrors packs first and each manifest last, and re-fetches
   * `repo` whenever its listed size changes. The transport must support `HubRequest.responseType: 'bytes'`.
   */
  standbyRepositories(auth: Bearer): Promise<StandbyRepositoriesResponse>;
  listStandbyObjects(auth: Bearer, destinationId: string, query?: { prefix?: StandbyObjectPrefix; after?: string; limit?: number }): Promise<StandbyObjectsResponse>;
  getStandbyObject(auth: Bearer, destinationId: string, name: string, range?: { start: number; end?: number }): Promise<StandbyObjectPiece>;

  /**
   * SaveSphere notes core (32-SS2, Milestone 867, PD-156, PD-158, PD-159, PD-160, PD-161). OWNER credential only (cookie: omit `auth`, the transport adds the CSRF
   * token; or an owner bearer; a device token is 403, an ingest token 401). A refusal is a `HubApiError` whose `reason` is the SaveSphere reason (`vault-type`, `cycle`,
   * `tag-exists`, `update-too-large`, ...). `saveSphereUpdateItem` always answers with the merge outcome: `applied`, `merged`, `unchanged`, or `conflict-copied`
   * (the Hub answers that one with HTTP 409 and the committed outcome, which this method returns instead of throwing; `conflictCopyId` names the new needs-review
   * item). Documents travel as base64 (standard alphabet, padded): `saveSphereGetDoc` returns the merged state and the update number it covers,
   * `saveSpherePushDocUpdates` pushes a batch (at most 512 KiB decoded, each update at most 256 KiB; a refusal is 413 with reason `update-too-large`, `batch-too-large`
   * or `doc-too-large`) and `saveSpherePullDocUpdates` reads the Hub's numbered log after a number. The live editor uses the document socket (not a client method).
   * The device-credential variants of the feed and the document updates arrive with the replica routes of Milestone 876.
   */
  saveSphereCreateItem(auth: Bearer, body: SaveSphereItemCreateRequest): Promise<SaveSphereItem>;
  /** Creates a canvas item and its empty `canvas` document (32-SS4, Milestone 990, PD-218, PD-233); owner credential, audited as `savesphere.canvas-created`. A canvas is never a vault item. */
  saveSphereCreateCanvas(auth: Bearer, body?: SaveSphereCanvasCreateRequest): Promise<SaveSphereItem>;
  saveSphereListItems(auth: Bearer, options?: SaveSphereItemListOptions): Promise<SaveSphereItemPage>;
  /**
   * Ranked full-text search over note passages and item titles (Milestone 869). `q` is raw user input (the Hub quotes every term, so operators are plain text and
   * the last bare term is a prefix); the answer carries plain text with highlight `ranges`, never markup. Owner only; the trash is excluded unless `trashed` says so.
   */
  saveSphereSearch(auth: Bearer, q: string, options?: SaveSphereSearchOptions): Promise<SaveSphereSearchResponse>;
  saveSphereGetItem(auth: Bearer, id: string): Promise<SaveSphereItem>;
  saveSphereUpdateItem(auth: Bearer, id: string, body: SaveSphereItemUpdateRequest): Promise<SaveSphereItemUpdateResult>;
  saveSphereTrashItem(auth: Bearer, id: string): Promise<SaveSphereItem>;
  saveSphereRestoreItem(auth: Bearer, id: string): Promise<SaveSphereItem>;
  saveSphereResolveItemReview(auth: Bearer, id: string): Promise<SaveSphereItem>;
  saveSphereListNeedsReview(auth: Bearer, page?: { limit?: number; cursor?: string }): Promise<SaveSphereItemPage>;
  saveSphereAddItemTag(auth: Bearer, id: string, name: string): Promise<SaveSphereTagAddedResponse>;
  saveSphereRemoveItemTag(auth: Bearer, id: string, name: string): Promise<SaveSphereTagRemovedResponse>;
  saveSphereCreateCollection(auth: Bearer, body: SaveSphereCollectionCreateRequest): Promise<SaveSphereCollection>;
  saveSphereListCollections(auth: Bearer, options?: { includeTrashed?: boolean }): Promise<SaveSphereCollectionsResponse>;
  saveSphereCollectionTree(auth: Bearer, options?: { includeTrashed?: boolean }): Promise<SaveSphereCollectionTreeResponse>;
  saveSphereUpdateCollection(auth: Bearer, id: string, body: SaveSphereCollectionUpdateRequest): Promise<SaveSphereCollection>;
  saveSphereReorderCollections(auth: Bearer, body: SaveSphereCollectionReorderRequest): Promise<SaveSphereCollectionsResponse>;
  saveSphereTrashCollection(auth: Bearer, id: string): Promise<SaveSphereCollection>;
  saveSphereRestoreCollection(auth: Bearer, id: string): Promise<SaveSphereCollection>;
  saveSphereListCollectionItems(auth: Bearer, id: string, options?: Omit<SaveSphereItemListOptions, 'collectionId' | 'needsReview'>): Promise<SaveSphereItemPage>;
  saveSphereAddCollectionItem(auth: Bearer, id: string, itemId: string): Promise<SaveSphereMembershipAddedResponse>;
  saveSphereRemoveCollectionItem(auth: Bearer, id: string, itemId: string): Promise<SaveSphereMembershipRemovedResponse>;
  saveSphereListTags(auth: Bearer): Promise<SaveSphereTagsResponse>;
  saveSphereRenameTag(auth: Bearer, id: string, name: string): Promise<SaveSphereTag>;
  saveSphereMergeTags(auth: Bearer, sourceId: string, targetId: string): Promise<SaveSphereTagMergeResponse>;
  saveSphereCreateLink(auth: Bearer, body: SaveSphereLinkCreateRequest): Promise<SaveSphereLink>;
  saveSphereUpdateLink(auth: Bearer, id: string, label: string | null): Promise<SaveSphereLink>;
  saveSphereDeleteLink(auth: Bearer, id: string): Promise<OkResponse>;
  saveSphereListItemLinks(auth: Bearer, id: string): Promise<SaveSphereLinksResponse>;
  saveSphereListBacklinks(auth: Bearer, id: string, query?: { blockId?: string; includeTrashed?: boolean; limit?: number; cursor?: string }): Promise<SaveSphereBacklinksResponse>;
  saveSphereReadFeed(auth: Bearer, query?: { afterSeq?: number; limit?: number }): Promise<SaveSphereFeedResponse>;
  /** The three document calls take an optional `docId` (PD-218, Milestone 967): absent is the item's note body; a `doc_id` addresses its `canvas` or one `pdf-annotations` layer. */
  saveSphereGetDoc(auth: Bearer, id: string, docId?: string): Promise<SaveSphereDocStateResponse>;
  saveSpherePushDocUpdates(auth: Bearer, id: string, updates: readonly string[], docId?: string): Promise<SaveSphereDocPushResponse>;
  saveSpherePullDocUpdates(auth: Bearer, id: string, query?: { afterSeq?: number; limit?: number; docId?: string }): Promise<SaveSphereDocPullResponse>;

  /**
   * Attachments and the blob download (Milestone 868, PD-156, PD-167; same owner credentials as above). A file reaches SaveSphere by a COMPLETED resumable upload of
   * the owner's (`uploadFileResumable`, then `completeUpload`); `saveSphereAddAttachment` adopts it (a note's `attachment`, or a file item's `original`) and
   * `saveSphereCreateItem` with `file` creates a File item and its file in one step. A refusal is a `HubApiError` whose `reason` names the cause (`upload-not-complete`,
   * `not-found` for an unknown or someone else's upload, `exists`, `limit-exceeded`, `invalid`). Trash and restore are soft (nothing is deleted before the purge of
   * Milestone 874; an `original` cannot be trashed alone). `saveSphereGetBlob` fetches the bytes of a blob an attachment references, whole or one `range`
   * (inclusive; omit `end` for the rest), with `disposition: 'inline'` honoured only for inert media (`saveSphereBlobServing`); a hash no attachment references is 404.
   * The transport must support `HubRequest.responseType: 'bytes'`. A browser embeds `<img src>` or `<video src>` at `saveSphereBlobPath(sha)` instead (same-origin, cookie).
   */
  saveSphereAddAttachment(auth: Bearer, itemId: string, body: SaveSphereAttachmentCreateRequest): Promise<SaveSphereAttachment>;
  saveSphereListAttachments(auth: Bearer, itemId: string, options?: { trashed?: boolean | 'any' }): Promise<SaveSphereAttachmentsResponse>;
  saveSphereTrashAttachment(auth: Bearer, itemId: string, attachmentId: string): Promise<SaveSphereAttachment>;
  /**
   * Gets or creates the annotation layer of a PDF attachment (32-SS4, Milestone 976, PD-218, PD-226): the `pdf-annotations` document for exactly the bytes the attachment holds. Idempotent (`created` says whether this
   * call registered it); `docId` is what the document routes and the socket take. 404 for a missing, trashed or foreign attachment, 409 `unsupported-type` for a file that is not a PDF. The PDF blob is never touched.
   */
  saveSphereEnsureAnnotationLayer(auth: Bearer, itemId: string, attachmentId: string): Promise<SaveSphereAnnotationLayer>;
  /**
   * "Export annotated copy" of a PDF attachment (32-SS4, Milestone 980, PD-227): asks the Hub's `pdf.export-annotated` job to write the attachment's annotation layer into a NEW file item "<title> (annotated)" (real PDF annotations
   * appended as an incremental update, or burned into the pages with `flatten`). Owner credential. Answers `done` with the new item when that exact copy already exists, otherwise `pending` with the job to poll with
   * `saveSphereGetPdfExport`. 400 `vault-type` for a vault item, 404 for an unknown or trashed item or attachment, 409 `unsupported-type` for a file that is not a PDF.
   */
  saveSphereExportAnnotatedPdf(auth: Bearer, itemId: string, attachmentId: string, body?: { flatten?: boolean }): Promise<SaveSpherePdfExportStatus>;
  /** The state of one export request: `pending`, `done` (with the new item) or `failed` (with a closed `errorCode` and a calm `message`). 404 once the Hub has pruned the job. */
  saveSphereGetPdfExport(auth: Bearer, itemId: string, attachmentId: string, jobId: string): Promise<SaveSpherePdfExportStatus>;
  saveSphereRestoreAttachment(auth: Bearer, itemId: string, attachmentId: string): Promise<SaveSphereAttachment>;
  /**
   * Version history (Milestone 873, PD-165, PD-166, PD-170; owner only, online only). `saveSphereListHistory` pages an item's versions newest first (a version id is
   * `doc.<snapshotId>` for a document snapshot or `meta.<revision>` for a metadata revision); `saveSphereCompareVersions` returns both plain texts and a line diff (either
   * end may be `current`; both ends must be the same source); `saveSphereRestoreVersion` restores one as a forward edit (a document restore writes a `pre-restore`
   * snapshot first, so it is undoable; `changed: false` when the item already matches). `saveSphereGetHistorySettings` and `saveSphereUpdateHistorySettings` read and
   * change the tier days; a value under a floor is a 400 with reason `invalid` and the explanation in the message.
   */
  saveSphereListHistory(auth: Bearer, itemId: string, query?: { limit?: number; cursor?: string }): Promise<SaveSphereHistoryResponse>;
  saveSphereCompareVersions(auth: Bearer, itemId: string, from: string, to: string): Promise<SaveSphereHistoryCompareResponse>;
  saveSphereRestoreVersion(auth: Bearer, itemId: string, versionId: string): Promise<SaveSphereHistoryRestoreResponse>;
  saveSphereNameVersion(auth: Bearer, itemId: string, body: SaveSphereNameVersionRequest): Promise<SaveSphereHistoryVersion>;
  saveSphereGetHistorySettings(auth: Bearer): Promise<SaveSphereHistorySettings>;
  saveSphereUpdateHistorySettings(auth: Bearer, body: SaveSphereHistorySettingsRequest): Promise<SaveSphereHistorySettings>;
  /**
   * Bookmark link fetching (32-SS3, Milestone 896, PD-190; owner only). `saveSphereRefetchBookmark` queues the page metadata, icon and preview image fetch again for one bookmark
   * (it goes back to `pending`, runs even when automatic fetching is off) and answers the bookmark; a trashed, unknown or non-bookmark item is a 404.
   * `saveSphereGetLinkFetchSettings` and `saveSphereUpdateLinkFetchSettings` read and change the owner switch for AUTOMATIC fetching (`metadata`; off means a new bookmark is `skipped`).
   */
  saveSphereRefetchBookmark(auth: Bearer, itemId: string): Promise<SaveSphereBookmarkRefetchResponse>;
  /** One bookmark with its readable-text snapshot as Markdown text (32-SS3, Milestone 899; owner only). A trashed, unknown or non-bookmark item is a 404. */
  saveSphereGetBookmark(auth: Bearer, itemId: string): Promise<SaveSphereBookmarkView>;
  saveSphereGetLinkFetchSettings(auth: Bearer): Promise<SaveSphereLinkFetchSettings>;
  saveSphereUpdateLinkFetchSettings(auth: Bearer, body: SaveSphereLinkFetchSettingsRequest): Promise<SaveSphereLinkFetchSettings>;
  /**
   * The inbox (32-SS3, Milestone 898, PD-183; owner only). `saveSphereInboxList` lists the untriaged items newest first (filters: tab, type, capture channel, date, snoozed shown or isolated; keyset
   * paging; snoozed items are hidden by default); `saveSphereInboxCount` answers the badge and tab numbers and when the next snooze ends. `saveSphereInboxTriageItem` applies one action (`file`,
   * `tag`, `archive`, `trash`, `done`, `snooze`, `unsnooze`, `return`) to one item and answers the item (a refusal is the usual HTTP error); `saveSphereInboxTriage` and `saveSphereInboxSnooze`
   * apply it to up to 200 items, each its own transaction, and answer one result per item (a failed item does not fail the call).
   */
  saveSphereInboxList(auth: Bearer, options?: SaveSphereInboxListOptions): Promise<SaveSphereInboxListResponse>;
  saveSphereInboxCount(auth: Bearer): Promise<SaveSphereInboxCount>;
  saveSphereInboxTriageItem(auth: Bearer, itemId: string, body: SaveSphereInboxTriageRequest): Promise<SaveSphereInboxTriageResponse>;
  saveSphereInboxTriage(auth: Bearer, body: SaveSphereInboxBulkTriageRequest): Promise<SaveSphereInboxBulkResponse>;
  saveSphereInboxSnooze(auth: Bearer, body: SaveSphereInboxSnoozeRequest): Promise<SaveSphereInboxBulkResponse>;
  /**
   * Archive original of a video or social bookmark (32-SS3, Milestone 897, PD-191; owner only). `saveSphereArchiveBookmark` asks for the original to be saved with the owner's own
   * `yt-dlp`: it queues the job (`archiveState` `pending`) or records at once why it cannot run (`refused` and a closed `archiveError`), and answers the bookmark; a trashed, unknown or
   * non-bookmark item is a 404. `saveSphereGetArchiveSettings` reads the settings (the executables' paths, the size cap, the time limit and the switch) and
   * `saveSphereUpdateArchiveSettings` replaces them (needs step-up; a path that is not an existing file, or a `yt-dlp` that does not answer a version, is a 400).
   */
  saveSphereArchiveBookmark(auth: Bearer, itemId: string): Promise<SaveSphereBookmarkArchiveResponse>;
  saveSphereGetArchiveSettings(auth: Bearer): Promise<SaveSphereArchiveSettings>;
  saveSphereUpdateArchiveSettings(auth: Bearer, body: SaveSphereArchiveSettingsRequest): Promise<SaveSphereArchiveSettings>;
  /**
   * Mail ingest (32-SS3, Milestone 905 part B, PD-192). `ingestMail` is the Email Worker's call: `token` is the `dit_` secret holding `ingest:mail` ONLY, `raw` the `message/rfc822` bytes (at most
   * 25 MiB), and `meta.cfAuth` the Worker's normalised verdict (`dmarc=pass|fail|none|unavailable`); the client sends `x-dude-raw-size` itself. A message the Hub drops is still a 2xx
   * (`result: 'dropped'` with a closed `reason`), a first capture is 201 and a replay of its Message-ID 200 with `duplicate: true`; a 5xx is transient (retry). The three owner calls read and
   * replace the sender allowlist (exact addresses and `@domain` entries, at most 200; the replace needs step-up and an invalid entry is a 400) and read the counters (accepted, duplicates,
   * dropped by reason, unparseable, last received): counts only, never an address or a body.
   */
  ingestMail(token: string, raw: Uint8Array, meta: { cfAuth: MailCfAuthVerdict; envelopeFrom?: string; envelopeTo?: string }): Promise<MailIngestResponse>;
  saveSphereGetMailAllowlist(auth: Bearer): Promise<MailAllowlistResponse>;
  saveSphereSetMailAllowlist(auth: Bearer, entries: readonly string[]): Promise<MailAllowlistResponse>;
  saveSphereGetMailSettings(auth: Bearer): Promise<MailSettingsResponse>;
  /**
   * The `save@` mail Worker deploy (Milestone 906, PD-192; owner only, needs step-up). The Hub uploads its Email Worker to the owner's Cloudflare account and routes `save@<domain>` to it. `apiToken` is
   * a short-lived Cloudflare API token used for this one request (never stored, logged or audited); the Hub mints and rotates the Worker's own `ingest:mail` token. The answer is closed words:
   * a `result` (`email-routing-off` means nothing was uploaded: enable Email Routing once in the dashboard) and one outcome per step. A re-run updates.
   */
  saveSphereDeployMailWorker(auth: Bearer, body: MailWorkerDeployRequest): Promise<MailWorkerDeployResponse>;
  /**
   * The Gmail connector (Milestone 907, PD-192; owner only). `saveSphereListMailConnections` reads the linked accounts, the state of the Google OAuth client (the sign-in client is reused) and the redirect URI to
   * register on it. `saveSphereStartGmailConsent` (needs step-up) starts ONE in-memory consent for the read-only `gmail.readonly` scope and returns Google's consent URL; the owner approves in the browser,
   * Google redirects to the Hub's callback (no client call), and `saveSphereGmailConsentStatus` polls where it stands. `saveSphereSetMailConnectionLabel` (step-up) changes the watched label,
   * `saveSphereSetMailConnectionEnabled` pauses or resumes polling, `saveSpherePollMailConnection` is 'Poll now' (one bounded run) and `saveSphereRemoveMailConnection` (step-up) deletes the stored token and asks
   * Google to revoke it (what was captured stays). The Hub never modifies the mailbox. Everything returned is a closed word or a count.
   */
  saveSphereListMailConnections(auth: Bearer): Promise<MailConnectionsResponse>;
  saveSphereStartGmailConsent(auth: Bearer, body?: GmailConsentRequest): Promise<GmailConsentStart>;
  saveSphereGmailConsentStatus(auth: Bearer, pendingId: string): Promise<GmailConsentStatus>;
  saveSphereSetMailConnectionLabel(auth: Bearer, id: string, labelName: string): Promise<MailConnection>;
  saveSphereSetMailConnectionEnabled(auth: Bearer, id: string, enabled: boolean): Promise<MailConnection>;
  saveSpherePollMailConnection(auth: Bearer, id: string): Promise<MailConnectionPollResponse>;
  saveSphereRemoveMailConnection(auth: Bearer, id: string): Promise<MailConnectionRemoveResponse>;
  /**
   * The Microsoft Graph connector (Milestone 908, PD-192; owner only; delegated read-only mail and, for work or school accounts, the Teams self-chat). `saveSphereListGraphConnections` reads the linked accounts and the
   * redirect URI to register on the owner's Azure app. `saveSphereStartGraphConsent` (needs step-up; `acknowledgedEmployerPolicy` is required for any authority but `consumers`) starts ONE in-memory consent
   * and returns Microsoft's consent URL; Microsoft redirects to the Hub's callback (no client call) and `saveSphereGraphConsentStatus` polls where it stands. `saveSphereListGraphFolders` lists the mailbox folders,
   * `saveSphereSetGraphWatch` (step-up) changes the watched folder and/or category, `saveSphereSetGraphTeams` (step-up) turns the Teams self-chat on or off, `saveSphereSetGraphEnabled` pauses or resumes,
   * `saveSpherePollGraphConnection` is 'Poll now' and `saveSphereRemoveGraphConnection` (step-up) deletes the stored token (Microsoft has no revoke endpoint).
   */
  saveSphereListGraphConnections(auth: Bearer): Promise<GraphConnectionsResponse>;
  saveSphereStartGraphConsent(auth: Bearer, body: GraphConsentRequest): Promise<GraphConsentStart>;
  saveSphereGraphConsentStatus(auth: Bearer, pendingId: string): Promise<GraphConsentStatus>;
  saveSphereListGraphFolders(auth: Bearer, id: string): Promise<GraphFoldersResponse>;
  saveSphereSetGraphWatch(auth: Bearer, id: string, body: GraphWatchRequest): Promise<GraphConnection>;
  saveSphereSetGraphTeams(auth: Bearer, id: string, body: GraphTeamsRequest): Promise<GraphConnection>;
  saveSphereSetGraphEnabled(auth: Bearer, id: string, enabled: boolean): Promise<GraphConnection>;
  saveSpherePollGraphConnection(auth: Bearer, id: string): Promise<GraphConnectionPollResponse>;
  saveSphereRemoveGraphConnection(auth: Bearer, id: string): Promise<GraphConnectionRemoveResponse>;
  /**
   * The IMAP connector (Milestone 909, PD-192; owner only; read-only: `EXAMINE` and `BODY.PEEK`, nothing in the mailbox is ever changed). `saveSphereListImapConnections` reads the connections and the limits.
   * `saveSphereCreateImapConnection` (needs step-up) takes the app password ONCE, tests the login and the folder, stores the password only in the Hub's secret store and returns the connection (a 400 with a
   * closed `imap-*` reason when the test fails; the same host, port and user name again replaces the password). `saveSphereListImapFolders` lists the mailbox's folders, `saveSphereSetImapFolder` (step-up)
   * tests and changes the watched folder, `saveSphereSetImapEnabled` pauses or resumes, `saveSpherePollImapConnection` is 'Poll now' and `saveSphereRemoveImapConnection` (step-up) deletes the stored password.
   */
  saveSphereListImapConnections(auth: Bearer): Promise<ImapConnectionsResponse>;
  saveSphereCreateImapConnection(auth: Bearer, body: ImapCreateRequest): Promise<ImapConnection>;
  saveSphereListImapFolders(auth: Bearer, id: string): Promise<ImapFoldersResponse>;
  saveSphereSetImapFolder(auth: Bearer, id: string, body: ImapSetFolderRequest): Promise<ImapConnection>;
  saveSphereSetImapEnabled(auth: Bearer, id: string, enabled: boolean): Promise<ImapConnection>;
  saveSpherePollImapConnection(auth: Bearer, id: string): Promise<ImapConnectionPollResponse>;
  saveSphereRemoveImapConnection(auth: Bearer, id: string): Promise<ImapConnectionRemoveResponse>;
  /**
   * Trash expiry and the permanent purge (Milestone 874, PD-130, PD-167; owner only, desktop and web only). `saveSphereTrashSummary` reads how many items the trash holds and how
   * many the daily job marked purge-eligible. `saveSpherePurgePreview` (needs step-up) changes nothing and returns what a purge of the selection would remove with a single-use,
   * 60-second `confirmToken` bound to the session and the exact selection (`itemIds` absent: every purge-eligible item); `saveSpherePurge` (needs step-up) sends the SAME
   * selection with that token and deletes. A stale, spent, expired or foreign token is 403 or 409 and deletes nothing. Backups keep purged data until their retention expires.
   */
  saveSphereTrashSummary(auth: Bearer): Promise<SaveSphereTrashSummary>;
  saveSpherePurgePreview(auth: Bearer, body?: SaveSpherePurgePreviewRequest): Promise<SaveSpherePurgePreview>;
  saveSpherePurge(auth: Bearer, body: SaveSpherePurgeRequest): Promise<SaveSpherePurgeResponse>;
  /**
   * Item types (32-SS5, Milestone 1007, PD-243; owner only, audited `savesphere.type-created|updated|deleted`). `saveSphereListTypes` answers every type row, the nine built-ins and the owner types, each with its live item and
   * property counts; `saveSphereGetType` one type with its property definitions. An owner type has base kind `note`; a built-in can be edited (name, icon, template, default notebook) but never deleted and never
   * given another base kind (409 `builtin-protected`). A name in use (case-insensitively) is 409 `name-taken`; the 101st owner type is 409 `limit-exceeded`. `saveSphereDeleteType` is a soft delete and is refused
   * (409 `type-has-items`) while any live item has the type: `saveSphereTypeMovePreview` (writes nothing) says what moving the items to another type of the same base kind would do and returns a single-use,
   * 60-second `confirmToken` bound to the exact selection; `saveSphereTypeMove` sends the SAME selection with that token and moves them as one undoable bulk revision. `saveSphereReorderTypes` puts the
   * requested IDs first and keeps the rest in place.
   */
  saveSphereListTypes(auth: Bearer, options?: { includeDeleted?: boolean }): Promise<SaveSphereTypesResponse>;
  saveSphereGetType(auth: Bearer, id: string): Promise<SaveSphereTypeDetailResponse>;
  saveSphereCreateType(auth: Bearer, body: SaveSphereTypeCreateRequest): Promise<SaveSphereItemTypeEntry>;
  saveSphereUpdateType(auth: Bearer, id: string, body: SaveSphereTypeUpdateRequest): Promise<SaveSphereItemTypeEntry>;
  saveSphereDeleteType(auth: Bearer, id: string): Promise<SaveSphereItemTypeEntry>;
  saveSphereReorderTypes(auth: Bearer, body: SaveSphereTypeReorderRequest): Promise<SaveSphereTypesResponse>;
  saveSphereTypeMovePreview(auth: Bearer, id: string, body: SaveSphereTypeMovePreviewRequest): Promise<SaveSphereTypeMovePreview>;
  saveSphereTypeMove(auth: Bearer, id: string, body: SaveSphereTypeMoveRequest): Promise<SaveSphereTypeMoveResponse>;
  /**
   * Property definitions (32-SS5, Milestone 1007, PD-244, PD-245; owner only, audited `savesphere.property-defined|changed`). A definition belongs to one type and is keyed by a stable generated ID, never by its name.
   * `saveSphereListProperties` lists one type's definitions in order. `saveSphereCreateProperty` defines one of the ten kinds (at most 64 per type, a name unique within the type; a formula or rollup is checked by
   * the formula engine: 400 `invalid-formula`, 409 `cycle`). `saveSphereUpdateProperty` renames or reconfigures; a different `kind` is 409 `kind-change-requires-preview`. `saveSphereDeleteProperty` soft-deletes (a
   * built-in is 409 `builtin-protected`) and lists the formulas and rollups it breaks. `saveSpherePropertyKindChangePreview` (writes nothing) reports how many values convert exactly, are kept with loss, or are
   * dropped, with samples, and returns a single-use, 60-second `confirmToken`; `saveSpherePropertyKindChange` sends the SAME body with it and converts the values and the definition in one transaction.
   */
  saveSphereListProperties(auth: Bearer, typeId: string, options?: { includeDeleted?: boolean }): Promise<SaveSpherePropertiesResponse>;
  saveSphereCreateProperty(auth: Bearer, body: SaveSpherePropertyCreateRequest): Promise<SaveSpherePropertyDef>;
  saveSphereUpdateProperty(auth: Bearer, id: string, body: SaveSpherePropertyUpdateRequest): Promise<SaveSpherePropertyDef>;
  saveSphereDeleteProperty(auth: Bearer, id: string): Promise<SaveSpherePropertyDeleteResponse>;
  saveSphereReorderProperties(auth: Bearer, body: SaveSpherePropertyReorderRequest): Promise<SaveSpherePropertiesResponse>;
  saveSpherePropertyKindChangePreview(auth: Bearer, id: string, body: SaveSpherePropertyKindChangePreviewRequest): Promise<SaveSpherePropertyKindChangePreview>;
  saveSpherePropertyKindChange(auth: Bearer, id: string, body: SaveSpherePropertyKindChangeRequest): Promise<SaveSpherePropertyKindChangeResponse>;
  /** What setting one value on a selection would change (reads only). */
  saveSpherePropertyBulkSetPreview(auth: Bearer, id: string, body: SaveSpherePropertyBulkSetPreviewRequest): Promise<SaveSpherePropertyBulkSetPreview>;
  /**
   * One item's property values (32-SS5, Milestone 1007, PD-244; owner only; a vault item is 409 `vault-type`). `saveSphereGetItemProperties` reads the stored values (a formula or rollup is computed where it is
   * read, never stored) and the READ-ONLY `source_meta` block. `saveSphereUpdateItemProperties` sets or clears several values (`value: null` clears) and `saveSphereSetItemProperty` one; each change carries the
   * `basedOnRevision` the editor saw and merges when the value has moved on (add-wins for multi-select and relation, last-writer-wins with a `conflict` marker otherwise, text on the Hub). A value the
   * validator refuses is 400 `invalid-value` and nothing in the request is written; a property the item's type does not have is 409 `unknown-property`; a formula or rollup is 409 `computed-property`.
   */
  saveSphereGetItemProperties(auth: Bearer, itemId: string): Promise<SaveSphereItemPropertiesResponse>;
  /** Every formula and rollup of the item's type, worked out on the Hub (Milestone 1097). */
  saveSphereItemComputed(auth: Bearer, itemId: string): Promise<SaveSphereItemComputedResponse>;
  /** Records that the owner opened the item, for resurfacing (Milestone 1097). */
  saveSphereMarkItemOpened(auth: Bearer, itemId: string): Promise<SaveSphereItemOpenedResponse>;
  saveSphereUpdateItemProperties(auth: Bearer, itemId: string, body: SaveSphereItemPropertiesPatchRequest): Promise<SaveSphereItemPropertiesWriteResponse>;
  saveSphereSetItemProperty(auth: Bearer, itemId: string, propertyId: string, body: SaveSphereItemPropertyPutRequest): Promise<SaveSphereItemPropertiesWriteResponse>;
  /**
   * Views and query evaluation (32-SS5, Milestone 1011, PD-246; owner only; audited `savesphere.view-created|updated|deleted`, evaluation is read-only and audits nothing). A view is a saved query (source, filters,
   * sorts, group, visible properties, page size) over the portable query model; the Hub validates it against the live property definitions on every write (400 `invalid-query` with the closed `issues`) and allows
   * at most 200 (409 `limit-exceeded`). `saveSphereDeleteView` is a soft delete and answers the view. `saveSphereReorderViews` puts the requested IDs first. `saveSphereEvaluateView` runs the stored query one page at a time
   * (`cursor` is the previous page's `nextCursor`, bound to the view's query); `saveSphereEvaluateQuery` runs an ad hoc query the same way and stores nothing. A page carries the rows (item, visible stored values, visible
   * computed values or their typed errors), the group buckets, `plan` (`sql` or `candidate-scan`), `truncated` (a candidate scan hit its 5,000 cap) and `volatile` (depends on the clock: never cache).
   */
  saveSphereListViews(auth: Bearer, options?: { includeDeleted?: boolean }): Promise<SaveSphereViewsResponse>;
  saveSphereGetView(auth: Bearer, id: string): Promise<SaveSphereView>;
  saveSphereCreateView(auth: Bearer, body: SaveSphereViewCreateRequest): Promise<SaveSphereView>;
  saveSphereUpdateView(auth: Bearer, id: string, body: SaveSphereViewUpdateRequest): Promise<SaveSphereView>;
  saveSphereDeleteView(auth: Bearer, id: string): Promise<SaveSphereView>;
  saveSphereReorderViews(auth: Bearer, body: SaveSphereViewReorderRequest): Promise<SaveSphereViewsResponse>;
  saveSphereEvaluateView(auth: Bearer, id: string, body?: SaveSphereViewEvaluateRequest): Promise<SaveSphereQueryResult>;
  saveSphereEvaluateQuery(auth: Bearer, body: SaveSphereQueryRequest): Promise<SaveSphereQueryResult>;
  /**
   * Saved searches and smart collections (32-SS5, Milestone 1013, PD-246; owner only; audited `savesphere.saved-search-created|updated|deleted`, `savesphere.smart-collection-frozen`; evaluation and members are read-only and audit
   * nothing). A saved search is a name plus a query (no source: it searches everything), validated against the live property definitions on every write (400 `invalid-query` with `HubApiError.issues`), at most 100
   * (409 `limit-exceeded`). `saveSphereDeleteSavedSearch` is a soft delete and answers the search; one that backs a smart collection is 409 `saved-search-in-use`. `saveSphereEvaluateSavedSearch` re-runs the stored
   * query one page at a time. `saveSphereMakeSmartCollection` creates a new, empty collection whose membership IS the search (`smartCollectionOf`); an item cannot be added to it (409 `smart-collection-readonly`).
   * `saveSphereSmartCollectionMembers` evaluates it now, at most 5,000 members (`truncated`); a plain collection is 409 `not-smart-collection`. The freeze is two steps: `saveSphereFreezeCollectionPreview` changes
   * nothing and answers the count and a single-use 60-second `confirmToken`; `saveSphereFreezeCollection` (403 `confirmation-required`, 409 `stale-plan`) turns it into a normal collection holding those members as ONE
   * revision; `saveSphereUndoFreezeCollection` (with the `revisionId` the freeze answered) puts the smart collection back.
   */
  saveSphereListSavedSearches(auth: Bearer, options?: { includeDeleted?: boolean }): Promise<SaveSphereSavedSearchesResponse>;
  saveSphereGetSavedSearch(auth: Bearer, id: string): Promise<SaveSphereSavedSearch>;
  saveSphereCreateSavedSearch(auth: Bearer, body: SaveSphereSavedSearchCreateRequest): Promise<SaveSphereSavedSearch>;
  saveSphereUpdateSavedSearch(auth: Bearer, id: string, body: SaveSphereSavedSearchUpdateRequest): Promise<SaveSphereSavedSearch>;
  saveSphereDeleteSavedSearch(auth: Bearer, id: string): Promise<SaveSphereSavedSearch>;
  saveSphereReorderSavedSearches(auth: Bearer, body: SaveSphereSavedSearchReorderRequest): Promise<SaveSphereSavedSearchesResponse>;
  saveSphereEvaluateSavedSearch(auth: Bearer, id: string, body?: SaveSphereSavedSearchEvaluateRequest): Promise<SaveSphereQueryResult>;
  saveSphereMakeSmartCollection(auth: Bearer, savedSearchId: string, body?: SaveSphereSmartCollectionCreateRequest): Promise<SaveSphereSmartCollection>;
  saveSphereSmartCollectionMembers(auth: Bearer, collectionId: string, options?: { cursor?: string; pageSize?: number }): Promise<SaveSphereQueryResult>;
  saveSphereFreezeCollectionPreview(auth: Bearer, collectionId: string): Promise<SaveSphereSmartCollectionFreezePreview>;
  saveSphereFreezeCollection(auth: Bearer, collectionId: string, body: SaveSphereSmartCollectionFreezeRequest): Promise<SaveSphereSmartCollectionFreezeResponse>;
  saveSphereUndoFreezeCollection(auth: Bearer, collectionId: string, body: SaveSphereSmartCollectionFreezeUndoRequest): Promise<SaveSphereSmartCollectionFreezeUndoResponse>;
  /**
   * Tasks (32-SS5, Milestone 1015, PD-247; owner only, no step-up; audited `savesphere.task-completed` and `savesphere.task-completion-undone`, ids and counts only). `saveSphereCompleteTask` completes the task now
   * (a non-recurring task becomes `done`; an optional writer-minted `id` makes a replay harmless: `replayed: true`) and answers the task state, the completion log row and the `revisionId` to undo it; 404 for an unknown,
   * trashed or vault id, 400 for an item that is not a task or one that is already done. `saveSphereUndoTaskCompletion` (the `revisionId` or the `completionId`) restores what the completion replaced; 409 `stale-plan`
   * once the task changed. `saveSphereListTaskCompletions` is the log, newest first, one page (`nextCursor`). `saveSphereTasksSummary` counts live tasks against the 20,000-task soft limit.
   */
  saveSphereCompleteTask(auth: Bearer, taskId: string, body?: SaveSphereTaskCompleteRequest): Promise<SaveSphereTaskCompleteResponse>;
  saveSphereUndoTaskCompletion(auth: Bearer, taskId: string, body: SaveSphereTaskCompleteUndoRequest): Promise<SaveSphereTaskCompleteUndoResponse>;
  saveSphereListTaskCompletions(auth: Bearer, taskId: string, options?: { limit?: number; cursor?: string }): Promise<SaveSphereTaskCompletionsResponse>;
  saveSphereTasksSummary(auth: Bearer): Promise<SaveSphereTasksSummary>;
  /**
   * Recurrence (32-SS5, Milestone 1016, PD-248; owner only, no step-up). `saveSphereCompleteTask` accepts `tz` (the IANA zone a recurring task's wall time is read in; absent, the owner's stored zone) and, for a recurring
   * task, advances `due` instead of finishing it (`advanced: true`). `saveSphereSkipTask` advances a recurring task to its first occurrence after now WITHOUT a completion row and answers the `revisionId` to undo it
   * (audited `savesphere.task-skipped`); 400 for a task that does not recur or has no occurrence left. `saveSphereUndoTaskSkip` restores the due the skip replaced (409 `stale-plan` once the task changed; audited
   * `savesphere.task-skip-undone`).
   */
  saveSphereSkipTask(auth: Bearer, taskId: string, body?: SaveSphereTaskSkipRequest): Promise<SaveSphereTaskSkipResponse>;
  saveSphereUndoTaskSkip(auth: Bearer, taskId: string, body: SaveSphereTaskSkipUndoRequest): Promise<SaveSphereTaskSkipUndoResponse>;
  /**
   * Reminders (32-SS5, Milestone 1016, PD-248; owner only, no step-up; audited `savesphere.reminder-created`, `reminder-updated`, `reminder-deleted` and `savesphere.settings-changed`, ids and counts only).
   * `saveSphereListReminders` pages the reminders soonest first (filters `itemId`, `state`, `from`, `to`). `saveSphereCreateReminder` makes a CUSTOM reminder on a live item (404 for a vault, unknown or trashed id; 400
   * `limit-exceeded` at ten per item). `saveSphereUpdateReminder` snoozes, dismisses, marks fired or resets one (last writer wins; replaying it changes nothing) and moves a custom one. `saveSphereDeleteReminder`
   * deletes a custom one (a derived one is dismissed instead: 400). `saveSphereRescheduleReminders` recomputes the local-time reminders after a zone change (`newTz` is also stored) and answers counts only.
   * `saveSphereReminderSettings` and `saveSphereUpdateReminderSettings` read and change the default offsets, quiet hours and owner time zone (a change re-derives every task's reminders).
   */
  saveSphereListReminders(auth: Bearer, query?: { itemId?: string; state?: SaveSphereRemindersQuery['state']; from?: string; to?: string; limit?: number; cursor?: string }): Promise<SaveSphereRemindersResponse>;
  saveSphereCreateReminder(auth: Bearer, body: SaveSphereReminderCreateRequest): Promise<SaveSphereReminder>;
  saveSphereUpdateReminder(auth: Bearer, reminderId: string, body: SaveSphereReminderUpdateRequest): Promise<SaveSphereReminder>;
  saveSphereDeleteReminder(auth: Bearer, reminderId: string): Promise<SaveSphereReminderDeleteResponse>;
  saveSphereRescheduleReminders(auth: Bearer, body: SaveSphereRemindersRescheduleRequest): Promise<SaveSphereRemindersRescheduleResponse>;
  saveSphereReminderSettings(auth: Bearer): Promise<SaveSphereReminderSettings>;
  saveSphereUpdateReminderSettings(auth: Bearer, body: SaveSphereReminderSettingsUpdate): Promise<SaveSphereReminderSettings>;
  /**
   * Flashcards (32-SS5, Milestone 1018, PD-250; owner only, no step-up; audited `savesphere.cards-created`, `savesphere.card-reviewed`, `savesphere.cards-reset` and `savesphere.settings-changed`, ids and counts only).
   * `saveSphereCardsMakePreview` plans the cards of a note into a deck and answers the plan with a single-use 60-second token (nothing changes); `saveSphereCardsMakeConfirm` re-plans and creates them (403 `confirmation-required`
   * for a missing, used or foreign token, 409 `stale-plan` when the note changed, 404 for a vault, unknown or trashed note). `saveSphereListDecks` answers each deck with its due and new counts; `saveSphereDeckQueue` the
   * day's queue under the daily limits. `saveSphereRateCard` appends a review (idempotent on its id) and `saveSphereUndoCardReview` cancels the last one with a compensating entry. `saveSphereCardsResetPreview` and
   * `saveSphereCardsResetConfirm` are the two steps of Reset scheduling (a deck or one card; the log keeps every review) and `saveSphereUndoCardsReset` re-appends what a reset cancelled (409 `stale-plan` after a newer review).
   * `saveSphereCardsSettings` and `saveSphereUpdateCardsSettings` read and change the daily new and review limits.
   */
  saveSphereCardsMakePreview(auth: Bearer, body: SaveSphereCardsMakeRequest): Promise<SaveSphereCardsMakePreview>;
  saveSphereCardsMakeConfirm(auth: Bearer, body: SaveSphereCardsMakeConfirmRequest): Promise<SaveSphereCardsMakeResponse>;
  saveSphereListDecks(auth: Bearer): Promise<SaveSphereDecksResponse>;
  saveSphereDeckQueue(auth: Bearer, deckId: string, query?: { limit?: number }): Promise<SaveSphereQueueResponse>;
  saveSphereRateCard(auth: Bearer, itemId: string, ordinal: number, body: SaveSphereCardReviewRequest): Promise<SaveSphereCardReviewResponse>;
  saveSphereUndoCardReview(auth: Bearer, itemId: string, ordinal: number, body: SaveSphereCardReviewUndoRequest): Promise<SaveSphereCardReviewResponse>;
  saveSphereCardsResetPreview(auth: Bearer, body: SaveSphereCardsResetRequest): Promise<SaveSphereCardsResetPreview>;
  saveSphereCardsResetConfirm(auth: Bearer, body: SaveSphereCardsResetConfirmRequest): Promise<SaveSphereCardsResetResponse>;
  saveSphereUndoCardsReset(auth: Bearer, body: SaveSphereCardsResetUndoRequest): Promise<SaveSphereCardsResetUndoResponse>;
  /**
   * The AI foundation (32-SS5, Milestone 1025, PD-252, PD-253, PD-263, PD-264; owner only; nothing here calls a provider, adapters arrive with Milestone 1026). Everything is OFF and the monthly cap is 0 until the owner changes them.
   * `saveSphereAiSettings` reads every task's enablement and provider choice, the providers (with `keyPresent`, never a key), the cap, the auto-apply threshold, the pause and `warnings` (for example a cloud task on with a zero cap);
   * `saveSphereAiUpdateSettings` changes tasks, threshold and pause (audit `savesphere.ai-task-enabled|disabled`). Step-up is needed for `saveSphereAiAddProvider`, `saveSphereAiRemoveProvider` (also clears its key and turns its tasks
   * off), `saveSphereAiSetKey` and `saveSphereAiClearKey` (WRITE-ONLY: the answer is presence only) and `saveSphereAiSetCap`. `saveSphereAiLedger`, `saveSphereAiUsage` and `saveSphereAiDisclosure` are reads (counts, ids and micro-USD only;
   * the disclosure texts are the one source the settings panel shows).
   */
  saveSphereAiSettings(auth: Bearer): Promise<SaveSphereAiSettings>;
  saveSphereAiUpdateSettings(auth: Bearer, body: SaveSphereAiSettingsUpdate): Promise<SaveSphereAiSettings>;
  /**
   * Adds a provider (Milestone 1026). A `local-openai` base URL outside the private range answers `{ status: 'confirmation-required', confirmToken, host, ... }` and writes nothing; send the SAME body again with
   * `confirmToken` to confirm that named host (single-use, 60 seconds, bound to the session, provider id, host and port; a bad token is 403 `confirmation-required`).
   */
  saveSphereAiAddProvider(auth: Bearer, body: SaveSphereAiProviderCreate): Promise<SaveSphereAiProviderAddResponse>;
  saveSphereAiRemoveProvider(auth: Bearer, providerId: string): Promise<SaveSphereAiProviderRemoveResponse>;
  /** Replaces a provider's model list and the owner's price estimates (Milestone 1033; step-up). Answers the provider as `GET /ai/settings` shows it. */
  saveSphereAiSetProviderModels(auth: Bearer, providerId: string, body: SaveSphereAiProviderModelsUpdate): Promise<SaveSphereAiProvider>;
  saveSphereAiSetKey(auth: Bearer, providerId: string, body: SaveSphereAiKeyRequest): Promise<SaveSphereAiKeyResponse>;
  saveSphereAiClearKey(auth: Bearer, providerId: string): Promise<SaveSphereAiKeyResponse>;
  saveSphereAiSetCap(auth: Bearer, body: SaveSphereAiCapRequest): Promise<SaveSphereAiCapResponse>;
  saveSphereAiLedger(auth: Bearer, query?: { month?: string; limit?: number }): Promise<SaveSphereAiLedgerResponse>;
  saveSphereAiUsage(auth: Bearer): Promise<SaveSphereAiUsageResponse>;
  saveSphereAiDisclosure(auth: Bearer): Promise<SaveSphereAiDisclosureResponse>;
  /**
   * The AI pipeline (32-SS5, Milestone 1027; owner only): `saveSphereAiProcessing` is the status (queue depth per AI kind, task state, last error code, backfill progress, provenance summary), `saveSphereAiPause` and
   * `saveSphereAiResume` the global pause, `saveSphereAiCancelQueued` removes the queued jobs of one kind, and `saveSphereItemDerived` lists an item's AI artifacts with provenance (never their content).
   */
  saveSphereAiProcessing(auth: Bearer): Promise<SaveSphereAiProcessingStatus>;
  saveSphereAiPause(auth: Bearer): Promise<SaveSphereAiPauseResponse>;
  saveSphereAiResume(auth: Bearer): Promise<SaveSphereAiPauseResponse>;
  saveSphereAiCancelQueued(auth: Bearer, body: SaveSphereAiCancelRequest): Promise<SaveSphereAiCancelResponse>;
  saveSphereItemDerived(auth: Bearer, itemId: string): Promise<SaveSphereItemDerivedResponse>;
  /**
   * The embeddings (32-SS5, Milestone 1028; owner only): `saveSphereAiEmbeddings` is the status (availability as a closed code, the model, the counts, the last drift summary, the backfill), `saveSphereAiEmbeddingsDriftCheck`
   * compares the vector store with the passages (`repair: true` also enqueues `ai.embed` and deletes orphans), and the rebuild is two steps like the other previewed actions: `saveSphereAiEmbeddingsRebuildPreview` changes nothing
   * and answers a single-use token, `saveSphereAiEmbeddingsRebuild` (the second step) discards every vector and restarts the backfill. Counts only, never a passage or a vector.
   */
  saveSphereAiEmbeddings(auth: Bearer): Promise<SaveSphereEmbeddingsStatus>;
  saveSphereAiEmbeddingsDriftCheck(auth: Bearer, body?: SaveSphereEmbeddingsDriftRequest): Promise<SaveSphereEmbeddingsDriftReport>;
  saveSphereAiEmbeddingsRebuildPreview(auth: Bearer): Promise<SaveSphereEmbeddingsRebuildPreview>;
  saveSphereAiEmbeddingsRebuild(auth: Bearer, body: SaveSphereEmbeddingsRebuildRequest): Promise<SaveSphereEmbeddingsRebuildResponse>;
  /** The local embedding model's state (Milestone 1028; owner only): the pinned files, the last install error code, the runtime and engine state. `saveSphereAiEmbeddingModelInstall` (owner plus step-up) starts the opt-in, hash-pinned download in the background and answers the status. */
  saveSphereAiEmbeddingModel(auth: Bearer): Promise<SaveSphereEmbeddingModelStatus>;
  saveSphereAiEmbeddingModelInstall(auth: Bearer): Promise<SaveSphereEmbeddingModelStatus>;
  /**
   * The local transcription engine (32-SS5, Milestone 1030; owner only): `saveSphereAiTranscription` is the status (sidecar and engine state, the three models, the queue, the running transcription's progress, the limits),
   * `saveSphereAiTranscriptionModelInstall` (owner plus step-up) starts the opt-in, hash-pinned model download in the background and answers the status (409 `model-refused` for a model this host may not run, 400 `unknown-model`),
   * `saveSphereAiTranscriptionSettings` chooses the model, and `saveSphereTranscribeItem` queues an item's recordings (one when `attachmentId` is given): a request the engine cannot honour answers `{ state: 'skipped', reason }`.
   */
  saveSphereAiTranscription(auth: Bearer): Promise<SaveSphereTranscriptionStatus>;
  saveSphereAiTranscriptionModelInstall(auth: Bearer, body: SaveSphereTranscriptionModelRequest): Promise<SaveSphereTranscriptionStatus>;
  saveSphereAiTranscriptionSettings(auth: Bearer, body: SaveSphereTranscriptionModelRequest): Promise<SaveSphereTranscriptionStatus>;
  saveSphereTranscribeItem(auth: Bearer, itemId: string, body?: SaveSphereTranscribeRequest): Promise<SaveSphereTranscribeResponse>;
  /** The item's recordings with their transcript state and, when done, the timestamped segments (Milestone 1030; owner only; 404 for an unknown, trashed or vault item). */
  saveSphereItemTranscripts(auth: Bearer, itemId: string): Promise<SaveSphereItemTranscripts>;
  /**
   * Cloud recognition of one item through the AI broker (32-SS5, Milestone 1031; owner only; 404 for an unknown, trashed or vault item, 409 `unavailable` without the service). `saveSphereRecognizeCloud` queues one job per
   * page or image without a cloud result, up to the monthly page cap, and answers how many were queued and how many were refused up front with their closed codes; `dryRun: true` queues nothing (the confirm's page count). It
   * never sends anything itself. `saveSphereSetItemNeverCloud` sets or clears the item's "never send to cloud" flag (a queued job re-checks it before the broker is called).
   */
  saveSphereRecognizeCloud(auth: Bearer, itemId: string, body?: SaveSphereRecognizeCloudRequest): Promise<SaveSphereRecognizeCloudResponse>;
  saveSphereSetItemNeverCloud(auth: Bearer, itemId: string, value: boolean): Promise<SaveSphereNeverCloudResponse>;
  /**
   * Confidence-gated organization (32-SS5, Milestone 1032, PD-257; owner only, audited `savesphere.ai-proposal-applied|ai-proposal-rejected|ai-pin-set`; a vault item is 404). `saveSphereAiProposals` lists suggestions (default the open ones;
   * per-field value, confidence and reason, near-duplicates with a small diff, never body text) and `saveSphereItemProposal` the latest open one of an item (`proposal: null` when none). `saveSphereAcceptProposal` applies the named fields
   * (every suggested one by default) as ONE undoable revision attributed to AI; `edits` are the owner's own values, validated by the same allowlist and pinned; 409 `stale-proposal` when the text changed since, 409 `proposal-decided` for
   * a decided one. `saveSphereRejectProposal` records the rejection, pins the rejected fields and teaches the Hub-local prior. `saveSphereSetItemPins` pins fields explicitly. `saveSphereOrganizeItem` only queues a fresh
   * `ai.organize` job. `saveSphereItemNearDuplicates` reads the vectors (no model call; the AI never merges).
   */
  saveSphereAiProposals(auth: Bearer, query?: { itemId?: string; status?: SaveSphereProposalsQuery['status']; limit?: number }): Promise<SaveSphereProposalsResponse>;
  saveSphereItemProposal(auth: Bearer, itemId: string): Promise<SaveSphereItemProposalResponse>;
  saveSphereAcceptProposal(auth: Bearer, proposalId: string, body?: SaveSphereAcceptProposalRequest): Promise<SaveSphereAcceptProposalResponse>;
  saveSphereRejectProposal(auth: Bearer, proposalId: string, body?: SaveSphereRejectProposalRequest): Promise<SaveSphereRejectProposalResponse>;
  saveSphereUndoProposal(auth: Bearer, proposalId: string): Promise<SaveSphereUndoProposalResponse>;
  saveSphereSetItemPins(auth: Bearer, itemId: string, body: SaveSpherePinsRequest): Promise<SaveSpherePinsResponse>;
  saveSphereRemoveItemPin(auth: Bearer, itemId: string, field: 'title' | 'type' | 'tags' | 'destination'): Promise<SaveSpherePinsResponse>;
  saveSphereOrganizeItem(auth: Bearer, itemId: string): Promise<SaveSphereOrganizeRequestResponse>;
  saveSphereItemNearDuplicates(auth: Bearer, itemId: string): Promise<SaveSphereNearDuplicatesResponse>;
  /**
   * The Copilot (32-SS5, Milestone 1035, PD-258; owner only, audited `savesphere.copilot-answer|copilot-thread-created|copilot-thread-deleted`, counts only). `saveSphereCopilotAsk` retrieves passages (never the vault), calls the
   * broker under task `copilot`, verifies each cited handle and returns the answer with verified citations (item and block ids) and a disclosure summary; 409 with a closed `reason` when the task is off, paused, has no provider, the cap or
   * an item's never-send-to-cloud flag refuses, there is no source (`no-sources`), the thread is full (`thread-full`) or the model's answer did not fit the schema (`bad-answer`). `saveSphereCopilotPreview` runs the same retrieval and
   * NEVER calls a provider: which items and how many passages would be sent, the estimated cost and the cap check. Threads are Hub-only; `saveSphereCopilotDeleteAllThreads` needs `confirm: true`.
   */
  saveSphereCopilotAsk(auth: Bearer, body: SaveSphereCopilotAskRequest): Promise<SaveSphereCopilotAskResponse>;
  saveSphereCopilotPreview(auth: Bearer, body: SaveSphereCopilotPreviewRequest): Promise<SaveSphereCopilotPreviewResponse>;
  saveSphereCopilotThreads(auth: Bearer): Promise<SaveSphereCopilotThreadsResponse>;
  saveSphereCopilotThread(auth: Bearer, threadId: string): Promise<SaveSphereCopilotThread>;
  saveSphereCopilotDeleteThread(auth: Bearer, threadId: string): Promise<SaveSphereCopilotDeleteResponse>;
  saveSphereCopilotDeleteAllThreads(auth: Bearer, confirm: true): Promise<SaveSphereCopilotDeleteResponse>;
  /**
   * Summaries and related items (32-SS5, Milestone 1037, PD-258; owner only, audited `savesphere.summary-created|summary-deleted`, counts only). `saveSphereSummarize` reads the target's bounded passages (never the vault), calls the
   * AI broker once under task `summaries`, verifies the citations and stores the result separate from the owner's text (a 409 `reason` names why nothing was asked: off, paused, no provider, the cap, never send to cloud, no sources,
   * a model answer that did not fit). `saveSphereSummaryPreview` runs the same retrieval and NEVER calls a provider (the disclosure a cloud user sees first). `saveSphereGetSummary` returns the target's latest summary with `stale` computed now,
   * `saveSphereItemRelated` the item's links and vector neighbours with no model call.
   */
  saveSphereSummarize(auth: Bearer, target: SaveSphereSummaryTarget): Promise<SaveSphereSummarizeResponse>;
  saveSphereSummaryPreview(auth: Bearer, target: SaveSphereSummaryTarget): Promise<SaveSphereSummaryPreviewResponse>;
  saveSphereGetSummary(auth: Bearer, target: SaveSphereSummaryTarget): Promise<SaveSphereSummaryGetResponse>;
  saveSphereDeleteSummary(auth: Bearer, summaryId: string): Promise<SaveSphereSummaryDeleteResponse>;
  saveSphereItemRelated(auth: Bearer, itemId: string): Promise<SaveSphereRelatedResponse>;
  /**
   * Resurfacing (32-SS5, Milestone 1038, PD-259; owner only, `no-store`). `saveSphereResurface` is the deterministic rule engine's list over the Hub's data (`mode: 'review'` lifts the daily caps), optionally re-ordered by
   * vector similarity when `ai.resurface-rank` is on (it never adds or removes an item); `saveSphereResurfaceSettings` and its update read and change the rule toggles, caps and stale days (audited `savesphere.settings-changed`,
   * names only); `saveSphereItemResurface` records dismiss, snooze (`until`) or never-resurface as a field on the item and `saveSphereClearItemResurface` undoes it (both audited `savesphere.resurface-updated`, the action only).
   */
  saveSphereResurface(auth: Bearer, query?: SaveSphereResurfaceQuery): Promise<SaveSphereResurfaceResponse>;
  saveSphereResurfaceSettings(auth: Bearer): Promise<SaveSphereResurfaceSettings>;
  saveSphereUpdateResurfaceSettings(auth: Bearer, body: SaveSphereResurfaceSettingsUpdate): Promise<SaveSphereResurfaceSettings>;
  saveSphereItemResurface(auth: Bearer, itemId: string, body: SaveSphereResurfaceActionRequest): Promise<SaveSphereResurfaceActionResponse>;
  saveSphereClearItemResurface(auth: Bearer, itemId: string): Promise<SaveSphereResurfaceActionResponse>;
  /**
   * Notifications (32-SS5, Milestone 1039, PD-260; owner only, `no-store`). `saveSphereNotifyPreferences` and its update read and replace the owner's one preferences document (pause all, channel and kind switches, quiet
   * hours, the snooze default, the digest schedule; audited `savesphere.settings-changed`, group names only). `saveSphereNotifyTest` PREVIEWS the content-free payload (a fixed sentence, a count and a path) a test count would
   * produce on a channel and whether the saved preferences would deliver it now; it sends nothing outside the Hub (audited `savesphere.notification-sent`, channel and count). `saveSphereNotifyClientEvent` records what only
   * a client saw (a shown toast, a refused permission, a changed consent); the owner or a device token may send it.
   */
  saveSphereNotifyPreferences(auth: Bearer): Promise<SaveSphereNotifyPreferences>;
  saveSphereUpdateNotifyPreferences(auth: Bearer, body: SaveSphereNotifyPreferences): Promise<SaveSphereNotifyPreferences>;
  saveSphereNotifyTest(auth: Bearer, body: SaveSphereNotifyTestRequest): Promise<SaveSphereNotifyTestResponse>;
  saveSphereNotifyClientEvent(auth: Bearer, body: SaveSphereNotifyClientEventRequest): Promise<SaveSphereNotifyClientEventResponse>;
  /**
   * The email digest (32-SS5, Milestone 1041, PD-260; owner only, `no-store`). `saveSphereNotifyDigest` reads the state (accounts, schedule, last and next send, last outcome as a closed code, the exact fixed text);
   * `saveSphereUpdateNotifyDigest` saves the schedule and the account (enabling needs a send-granted, non-IMAP account and a Hub address). `saveSphereNotifyDigestTest` (step-up) really sends the fixed template with example
   * counts to the owner's own address; `saveSphereNotifyDigestConsent` (step-up) starts the explicit SEND re-consent for one connection (poll that provider's connector consent-status route with the `pendingId`) and
   * `saveSphereNotifyDigestRevoke` (step-up) drops the send grant. Audited `savesphere.email-digest-sent`, `savesphere.mail-send-scope-granted|revoked`: ids, counts and closed words, never content or an address.
   */
  saveSphereNotifyDigest(auth: Bearer): Promise<SaveSphereDigestState>;
  saveSphereUpdateNotifyDigest(auth: Bearer, body: SaveSphereDigestUpdate): Promise<SaveSphereDigestState>;
  saveSphereNotifyDigestTest(auth: Bearer): Promise<SaveSphereDigestTestResponse>;
  saveSphereNotifyDigestConsent(auth: Bearer, body: SaveSphereDigestConsentRequest): Promise<SaveSphereDigestConsentStart>;
  saveSphereNotifyDigestRevoke(auth: Bearer, body: SaveSphereDigestRevokeRequest): Promise<SaveSphereDigestRevokeResponse>;
  saveSphereCardsSettings(auth: Bearer): Promise<SaveSphereSrsSettings>;
  saveSphereUpdateCardsSettings(auth: Bearer, body: SaveSphereSrsSettingsUpdate): Promise<SaveSphereSrsSettings>;
  /**
   * Exports a deck and its sub-collections (every deck without `deckId`) as an Anki package (`apkg`), a Markdown list or a CSV (Milestone 1019, PD-250; owner only, no step-up, a read audited `savesphere.deck-exported`, ids
   * and counts only). Answers the file bytes with the server's file name and media type (the transport must support `responseType: 'bytes'`); 404 for an unknown deck, 409 `limit-exceeded` past 50,000 cards.
   */
  saveSphereExportDeck(auth: Bearer, options: { format: SaveSphereDeckExportFormat; deckId?: string }): Promise<{ bytes: Uint8Array; fileName: string; mediaType: string }>;
  /**
   * The journal (32-SS5, Milestone 1017, PD-249; owner only, no step-up). `saveSphereOpenJournalEntry` returns the entry of a day or an ISO week (`localDate` is the caller's local date, any date of the week for a `week`)
   * or creates it idempotently under its deterministic id; a trashed entry of that day is restored (`restored: true`); the answer carries the key date and the effective `builtin:journal` body `template`, which the CLIENT
   * applies to an empty body (audited `savesphere.journal-opened`; 400 for a malformed date). `saveSphereListJournalEntries` answers the ids, key dates and periods of the live entries in `from`..`to` (at most 400 days;
   * the calendar's dots). `saveSphereJournalOnThisDay` answers the day entries of prior years on `today`'s month and day.
   */
  saveSphereOpenJournalEntry(auth: Bearer, body: SaveSphereJournalOpenRequest): Promise<SaveSphereJournalOpenResponse>;
  saveSphereListJournalEntries(auth: Bearer, range: { from: string; to: string }): Promise<SaveSphereJournalEntriesResponse>;
  saveSphereJournalOnThisDay(auth: Bearer, today: string, options?: { maxYears?: number }): Promise<SaveSphereJournalOnThisDayResponse>;
  /**
   * The graph (32-SS5, Milestone 1020, PD-251; owner only, no step-up, READ only: no audit row, no write operation). `saveSphereGraphLocal` answers an item and the items within `depth` links (1 to 3, default 1) in either
   * direction with every link among them (404 for an unknown, trashed or vault id; `truncated` when the walk stopped at 5,000 nodes). `saveSphereGraphGlobal` answers the filtered live graph: `types`, `tags` and `collectionIds`
   * are lists (any member matches), `from` and `to` bound `updatedAt` (a date-only bound covers its day), `q` is a title substring, `showOrphans` (default false) shows the items with no link. Over 5,000 nodes or 20,000 edges
   * the answer is AGGREGATED into one cluster node per collection (`aggregated: true`, `clusters` listing them, node `type` `cluster`) and `expand` (cluster keys: a collection id, `unfiled`, `other`) re-expands collections
   * one at a time; what does not fit is in `refusedExpansions`. `layoutCacheKey` is the stable hash of the answer's node ids, edge ids and the default layout seed (the portable `layoutCacheKey`).
   */
  saveSphereGraphLocal(auth: Bearer, itemId: string, options?: { depth?: number }): Promise<SaveSphereGraphResponse>;
  saveSphereGraphGlobal(auth: Bearer, query?: { types?: readonly string[]; tags?: readonly string[]; collectionIds?: readonly string[]; from?: string; to?: string; q?: string; showOrphans?: boolean; expand?: readonly string[] }): Promise<SaveSphereGraphResponse>;
  /**
   * Text recognition (Milestone 983, PD-229, PD-235; owner only). `saveSphereRecognitionStatus` reads the engines (installed or not, which is active and why), the settings, the cloud-provider slot (`none` or the AI broker) and how many items still await text recognition. `saveSphereUpdateRecognitionSettings` changes the language, the confidence threshold and the cloud settings (a partial body). "Re-run recognition"
   * is previewed then confirmed like the purge: `saveSphereRecognitionRerunPreview` (needs step-up) changes nothing and returns the counts with a single-use `confirmToken`; `saveSphereRecognitionRerun` (needs
   * step-up) spends it and queues the `recognition.backfill` job. 409 `unavailable` when no engine is installed.
   */
  saveSphereRecognitionStatus(auth: Bearer): Promise<SaveSphereRecognitionStatus>;
  saveSphereUpdateRecognitionSettings(auth: Bearer, body: SaveSphereRecognitionSettingsUpdate): Promise<SaveSphereRecognitionSettings>;
  saveSphereRecognitionRerunPreview(auth: Bearer): Promise<SaveSphereRecognitionRerunPreview>;
  saveSphereRecognitionRerun(auth: Bearer, body: SaveSphereRecognitionRerunRequest): Promise<SaveSphereRecognitionRerunResponse>;
  saveSphereGetBlob(auth: Bearer, sha256: string, options?: { range?: { start: number; end?: number }; disposition?: SaveSphereBlobDisposition }): Promise<SaveSphereBlobPiece>;
  /**
   * The complete export (Milestone 885, PD-178, PD-179; owner only, never the Android vault token or a device token). `saveSphereExportPreview` changes nothing and returns the counts, the
   * estimated size, the vault state and a single-use 60-second `confirmToken` bound to the session and to `includeVault`; `saveSphereExportStart` sends the SAME choice with that token and
   * answers 202 with a `running` job (poll `saveSphereExportJob`). Including the vault needs step-up, an unlocked vault and `exportPassphrase` (never stored or logged; an import needs it).
   * `saveSphereExportDownload` streams the finished package as bytes (one `range` honoured; the transport must support `responseType: 'bytes'`); `saveSphereExportDelete` removes a package.
   */
  saveSphereExportPreview(auth: Bearer, body?: SaveSphereExportPreviewRequest): Promise<SaveSphereExportPreview>;
  saveSphereExportStart(auth: Bearer, body: SaveSphereExportRequest): Promise<SaveSphereExportJob>;
  saveSphereExportJobs(auth: Bearer): Promise<SaveSphereExportJobsResponse>;
  saveSphereExportJob(auth: Bearer, id: string): Promise<SaveSphereExportJob>;
  saveSphereExportDelete(auth: Bearer, id: string): Promise<SaveSphereExportDeleteResponse>;
  saveSphereExportDownload(auth: Bearer, id: string, options?: { range?: { start: number; end?: number } }): Promise<SaveSphereBlobPiece>;
  /**
   * The verified import of DUDE-DevTools's own export package (Milestone 886, PD-179; owner only, never the Android vault token or a device token). The package is first uploaded through the
   * resumable upload routes (`createUpload`, `uploadFileResumable`, `completeUpload`); the import routes name that upload. `saveSphereImportPreview` VERIFIES the package (checksums, paths,
   * structure, states, ceilings), writes and audits nothing, and returns the counts, the vault part's presence, the library's state and a single-use 60-second `confirmToken` bound to the
   * session and the package; a package that fails verification is a 400 `import-refused`. `saveSphereImportStart` (step-up always required) sends the SAME `uploadId` with that token, a
   * `mode` (`into-empty` by default, `merge-as-copies` into a library that already holds something) and, for a package with the vault, the owner's `exportPassphrase` (or `skipVault`); it
   * answers 202 with a `running` job to poll with `saveSphereImportJob`.
   */
  saveSphereImportPreview(auth: Bearer, body: SaveSphereImportPreviewRequest): Promise<SaveSphereImportPreview>;
  saveSphereImportStart(auth: Bearer, body: SaveSphereImportRequest): Promise<SaveSphereImportJob>;
  saveSphereImportJobs(auth: Bearer): Promise<SaveSphereImportJobsResponse>;
  saveSphereImportJob(auth: Bearer, id: string): Promise<SaveSphereImportJob>;
  /**
   * The import framework (32-SS3, Milestone 912, PD-197), under `/api/v1/savesphere/imports`; owner credential on every route. `saveSphereImportSources` lists the importers; `saveSphereImportStage` records a run for a
   * finished upload (202, state `staged`: poll `saveSphereImportRun` while it is `staged` or `parsing`); `saveSphereImportRunPreview` shows what a commit would do and the `digest` the commit repeats;
   * `saveSphereImportRunCommit` (step-up required) starts the batched commit (202, poll until `committed`); `saveSphereImportRunCancel` stops an unfinished run; `saveSphereImportRunReport` is the finished run's report.
   */
  saveSphereImportSources(auth: Bearer): Promise<SaveSphereImportSourcesResponse>;
  saveSphereImportStage(auth: Bearer, body: SaveSphereImportStageRequest): Promise<SaveSphereImportRun>;
  saveSphereImportRuns(auth: Bearer): Promise<SaveSphereImportRunsResponse>;
  saveSphereImportRun(auth: Bearer, id: string): Promise<SaveSphereImportRun>;
  saveSphereImportRunPreview(auth: Bearer, id: string): Promise<SaveSphereImportRunPreview>;
  saveSphereImportRunCommit(auth: Bearer, id: string, digest: string): Promise<SaveSphereImportRun>;
  saveSphereImportRunCancel(auth: Bearer, id: string): Promise<SaveSphereImportRun>;
  saveSphereImportRunReport(auth: Bearer, id: string): Promise<SaveSphereImportReport>;
  /**
   * OneNote and Teams through a linked Microsoft connection (32-SS3, Milestone 918), same imports routes and owner credential. `saveSphereImportGraphStart` creates a run from a connection (202; it only LISTS: poll the
   * run until `previewed` with `graph.phase` `listed`, then read the preview for the counts and the estimate); `saveSphereImportRunFetch` starts or resumes the throttled fetch of the page content with the listing's
   * `digest` (`finishNow` goes on with what is fetched); the ordinary preview, commit (step-up), cancel and report follow once `graph.phase` is `fetched`.
   */
  saveSphereImportGraphStart(auth: Bearer, body: SaveSphereImportGraphStartRequest): Promise<SaveSphereImportRun>;
  saveSphereImportRunFetch(auth: Bearer, id: string, body: SaveSphereImportGraphFetchRequest): Promise<SaveSphereImportRun>;
  /**
   * The SaveSphere replica (32-SS2, Milestone 876, PD-158, PD-159, PD-171, PD-174): DEVICE credential only (`auth` is the device `ddt_` token; an owner credential is
   * 403, a revoked token 401) and the device must have turned the `savesphere` sync category on in its own state report (`syncReportState`, else 403 reason
   * `category-disabled`). The order is `saveSphereReplicaEnable`, `saveSphereReplicaPreview` (reads what a first sync would copy, `budgetBytes` tries another budget),
   * `saveSphereReplicaConfirm` (records the budget and the owner's confirmation; until then the sync calls are 403 `replica-not-confirmed`), then the feed, operations,
   * document and blob calls. `saveSphereReplicaDisable` always works and forgets the confirmation (the next enable is a rebase). A refusal is a `HubApiError` with the
   * SaveSphere `reason`. `saveSphereReplicaPushOps` answers one result per operation (`applied` with its outcome, `duplicate` for a replay, `rejected` with the rule it
   * broke); the vault is never reachable. `saveSphereReplicaGetBlob` needs a transport honouring `HubRequest.responseType: 'bytes'`, like `saveSphereGetBlob`.
   */
  saveSphereReplicaEnable(auth: Bearer): Promise<SaveSphereReplicaState>;
  saveSphereReplicaPreview(auth: Bearer, options?: { budgetBytes?: number }): Promise<SaveSphereReplicaPreview>;
  saveSphereReplicaConfirm(auth: Bearer, body?: { budgetBytes?: number }): Promise<SaveSphereReplicaState>;
  saveSphereReplicaGetBudget(auth: Bearer): Promise<SaveSphereReplicaBudget>;
  saveSphereReplicaSetBudget(auth: Bearer, body: SaveSphereReplicaBudgetRequest): Promise<SaveSphereReplicaBudget>;
  saveSphereReplicaDisable(auth: Bearer): Promise<SaveSphereReplicaState>;
  /** A cursor behind compacted deletions rejects with `HubApiError` status 410, reason `cursor-expired`: resynchronize. */
  saveSphereReplicaReadFeed(auth: Bearer, query?: { afterSeq?: number; limit?: number; feedVersion?: number }): Promise<SaveSphereReplicaFeedResponse>;
  /** The current bodies of at most 100 entities a feed page named (`SAVESPHERE_REPLICA_ENTITIES_MAX`); what the replica may not hold, or that is gone, is in `missing`. */
  saveSphereReplicaReadEntities(auth: Bearer, refs: readonly SaveSphereReplicaEntityRef[]): Promise<SaveSphereReplicaEntitiesResponse>;
  saveSphereReplicaPushOps(auth: Bearer, ops: readonly SaveSphereReplicaOpEnvelope[]): Promise<SaveSphereReplicaOpsResponse>;
  saveSphereReplicaGetDoc(auth: Bearer, id: string, docId?: string): Promise<SaveSphereDocStateResponse>;
  saveSphereReplicaPushDocUpdates(auth: Bearer, id: string, updates: readonly string[], docId?: string): Promise<SaveSphereDocPushResponse>;
  saveSphereReplicaPullDocUpdates(auth: Bearer, id: string, query?: { afterSeq?: number; limit?: number; docId?: string }): Promise<SaveSphereDocPullResponse>;
  saveSphereReplicaGetBlob(auth: Bearer, sha256: string, options?: { range?: { start: number; end?: number }; disposition?: SaveSphereBlobDisposition }): Promise<SaveSphereBlobPiece>;
  /**
   * Adopts a COMPLETED upload of this device (the streaming transport of `uploadFileResumable` with the device token) as the item's attachment: the device-credential counterpart of
   * `saveSphereAddAttachment` (32-SS4, Milestone 972; same body, same record, same rules). Needs a confirmed replica; an item the replica cannot see (a vault id too) is 404.
   */
  saveSphereReplicaAddAttachment(auth: Bearer, itemId: string, body: SaveSphereAttachmentCreateRequest): Promise<SaveSphereAttachment>;
  /** The device-credential counterpart of `saveSphereEnsureAnnotationLayer` (32-SS4, Milestone 976): same answer, a confirmed replica, an item the replica cannot see (a vault id too) is 404. */
  saveSphereReplicaEnsureAnnotationLayer(auth: Bearer, itemId: string, attachmentId: string): Promise<SaveSphereAnnotationLayer>;

  /**
   * The SaveSphere vault (Milestone 883, PD-156, PD-175, PD-176, PD-177). Every call answers over the routes of `savesphere-vault.schema.ts`; a refusal is a `HubApiError` whose
   * `reason` names the cause: `vault-locked` (409), `no-vault` (404), `recovery-required` (409), `vault-exists` (409), `step-up-required` (403, the Hub's existing step-up
   * answer), `invalid-recovery-key` (403) and 423 `locked` while a password or recovery-key lockout runs. `auth` is an OWNER credential (the browser's cookie transport passes
   * `undefined`; the desktop its owner bearer `dob_`) for every method, or the Android VAULT TOKEN (`dvt_`, from `saveSphereVaultMintToken`) for the methods marked "(token ok)".
   * Plaintext appears only in the answers of an unlocked vault: item `fields`, `saveSphereVaultCopyField`, revisions, and the recovery key of `create` and `rotate` (once). A
   * vault item never appears in the ordinary item, search or feed methods.
   *
   * `saveSphereVaultMintToken` is the one method that takes a DEVICE token (`ddt_`) plus the owner password: it is the phone's password re-entry and returns a short-lived
   * vault-scoped bearer (default 10 minutes, at most 15), ONCE, to be held in memory only. Minting is the step-up of the token's `saveSphereVaultUnlock` for the first five minutes.
   * Create, unlock-with-recovery, rotate and destroy are owner only (a vault token is 403); the destroy is two steps (`saveSphereVaultDestroyPreview` then `saveSphereVaultDestroy`
   * with the preview's single-use 60-second `confirmToken`).
   */
  /** Where the vault is and how big it is; readable while locked (token ok). */
  saveSphereVaultStatus(auth: Bearer): Promise<SaveSphereVaultStatus>;
  /** Makes the vault (owner, step-up). The recovery key in the answer is shown once; the vault is left unlocked. */
  saveSphereVaultCreate(auth: Bearer): Promise<SaveSphereVaultCreateResponse>;
  /** Opens the vault with the machine-bound key (needs step-up; token ok within its first five minutes). */
  /** Opens the vault (step-up). `client: 'desktop'` (vault token only) also writes the Hub audit event `savesphere.vault-desktop-unlock`. */
  saveSphereVaultUnlock(auth: Bearer, options?: { client?: SaveSphereVaultClient }): Promise<SaveSphereVaultStatus>;
  /** Opens the vault with the printable recovery key and re-wraps it under this machine (owner, step-up). A wrong key is 403 and counts toward a lockout. */
  saveSphereVaultUnlockWithRecovery(auth: Bearer, recoveryKey: string): Promise<SaveSphereVaultStatus>;
  /** Locks the vault now (token ok). */
  saveSphereVaultLock(auth: Bearer, options?: { client?: SaveSphereVaultClient; reason?: SaveSphereVaultDesktopLockReason }): Promise<SaveSphereVaultLockResponse>;
  /** DEVICE token plus the owner password: mints the Android vault token. A wrong password is 403 (and counts toward the owner lockout), a lockout 423. */
  saveSphereVaultMintToken(auth: Bearer, password: string, options?: { ttlSeconds?: number }): Promise<SaveSphereVaultTokenResponse>;
  /** (token ok) */
  saveSphereVaultCreateItem(auth: Bearer, body: SaveSphereVaultItemCreateRequest): Promise<SaveSphereVaultItem>;
  /** Titles and metadata only, never fields; `trashed: true` lists only the trashed ones (token ok). */
  saveSphereVaultListItems(auth: Bearer, options?: { trashed?: boolean }): Promise<SaveSphereVaultListResponse>;
  /** (token ok) */
  saveSphereVaultGetItem(auth: Bearer, id: string): Promise<SaveSphereVaultItem>;
  /** Last writer wins: `superseded` says the item had moved past `basedOnRevision` (token ok). */
  saveSphereVaultUpdateItem(auth: Bearer, id: string, body: SaveSphereVaultItemUpdateRequest): Promise<SaveSphereVaultUpdateResponse>;
  saveSphereVaultTrashItem(auth: Bearer, id: string): Promise<SaveSphereVaultItemSummary>;
  saveSphereVaultRestoreItem(auth: Bearer, id: string): Promise<SaveSphereVaultItemSummary>;
  saveSphereVaultListRevisions(auth: Bearer, id: string): Promise<SaveSphereVaultRevisionsResponse>;
  /**
   * The encrypted files of a vault item (Milestone 1088; token ok, unlocked vault). Add: `BeginFile`, then `PutFileChunk` for every index below `chunkCount` (each `chunkBytes` long,
   * the last one shorter), then `CompleteFile`. Read: `GetFileChunk` for every index of a listed file. `uploadVaultFile` and `downloadVaultFile` do the loops. Delete is
   * permanent: `DeleteFilePreview`, then `DeleteFile` with its token (both need step-up).
   */
  saveSphereVaultListFiles(auth: Bearer, id: string): Promise<SaveSphereVaultFileListResponse>;
  saveSphereVaultBeginFile(auth: Bearer, id: string, body: SaveSphereVaultFileBeginRequest): Promise<SaveSphereVaultFileBeginResponse>;
  saveSphereVaultPutFileChunk(auth: Bearer, id: string, fileId: string, index: number, bytes: Uint8Array): Promise<SaveSphereVaultFileChunkAck>;
  saveSphereVaultCompleteFile(auth: Bearer, id: string, fileId: string): Promise<SaveSphereVaultFile>;
  saveSphereVaultGetFileChunk(auth: Bearer, id: string, fileId: string, index: number): Promise<Uint8Array>;
  saveSphereVaultDeleteFilePreview(auth: Bearer, id: string, fileId: string): Promise<SaveSphereVaultFileDeletePreview>;
  saveSphereVaultDeleteFile(auth: Bearer, id: string, fileId: string, confirmToken: string): Promise<SaveSphereVaultFileDeleteResponse>;
  saveSphereVaultGetRevision(auth: Bearer, id: string, revision: number): Promise<SaveSphereVaultItem>;
  /** In-memory search over titles and non-secret fields (token ok). */
  saveSphereVaultSearch(auth: Bearer, q: string, options?: Omit<SaveSphereVaultSearchRequest, 'q'>): Promise<SaveSphereVaultListResponse>;
  /** The value of ONE named field, for the clipboard; the answer is `no-store` and the audit row names the item and the field only (token ok). */
  saveSphereVaultCopyField(auth: Bearer, id: string, field: string): Promise<SaveSphereVaultCopyResponse>;
  /** Owner, step-up, unlocked: a new data key and a new recovery key (once). */
  saveSphereVaultRotate(auth: Bearer): Promise<SaveSphereVaultRotateResponse>;
  /** Owner, step-up: changes nothing; what a destroy removes and a single-use 60-second `confirmToken`. */
  saveSphereVaultDestroyPreview(auth: Bearer): Promise<SaveSphereVaultDestroyPreview>;
  /** Owner, step-up, the preview's token: permanently deletes the vault and its machine key. */
  saveSphereVaultDestroy(auth: Bearer, confirmToken: string): Promise<SaveSphereVaultDestroyResponse>;
  /** Owner, step-up, unlocked vault: changes nothing; what moving an item into the vault keeps and deletes, and a single-use 60-second `confirmToken`. */
  saveSphereVaultMovePreview(auth: Bearer, itemId: string): Promise<SaveSphereVaultMovePreview>;
  /** Owner, step-up, unlocked vault and that token: moves the item. `moveFiles` must be true when it has files (they are encrypted into the vault). */
  saveSphereVaultMove(auth: Bearer, body: SaveSphereVaultMoveRequest): Promise<SaveSphereVaultMoveResponse>;

  // Synchronization (Phase 31D). Device token required, except summary and the environment clear (owner).
  syncPush(auth: Bearer, ops: readonly SyncOp[], options?: SyncPushOptions): Promise<SyncPushResponse>;
  /** A cursor older than the Hub's retained history rejects with `HubApiError` status 410, code `cursor-expired`. */
  syncChanges(auth: Bearer, after: number, limit?: number, categories?: readonly SyncCategory[]): Promise<SyncChangesResponse>;
  /** Omit categories for legacy unfiltered reads; an explicit filter must be unique and nonempty. Re-enabled categories need a fresh snapshot. */
  syncSnapshot(auth: Bearer, page?: { afterType?: string; afterId?: string; limit?: number; categories?: readonly SyncCategory[] }): Promise<SyncSnapshotResponse>;
  syncReportState(auth: Bearer, report: SyncStateReport): Promise<SyncStateResponse>;
  syncSummary(auth: Bearer): Promise<SyncSummary>;
  syncClearPreview(auth: Bearer): Promise<SyncClearPreview>;
  syncClear(auth: Bearer, confirmationId: string): Promise<SyncClearResponse>;

  // Hub web records (Phase 31E). Owner cookie session plus CSRF only (no `auth`): the browser stores the cookie and the transport adds the token.
  webAttach(body: WebAttachRequest): Promise<WebAttachResponse>;
  webSnapshot(page?: { afterType?: string; afterId?: string; limit?: number }): Promise<SyncSnapshotResponse>;
  /** A cursor older than the retained history rejects with `HubApiError` status 410, code `cursor-expired`; no attached browser rejects 409 `not-attached`. */
  webChanges(after: number, limit?: number): Promise<SyncChangesResponse>;
  webPush(ops: readonly SyncOp[], options?: SyncPushOptions): Promise<SyncPushResponse>;
  webState(report: SyncStateReport): Promise<SyncStateResponse>;
  webAccessGet(): Promise<WebAccessResponse>;
  webAccessSet(category: SyncCategory, enabled: boolean): Promise<WebAccessResponse>;
}

const P = HUB_API_PREFIX;

function bytesToBase64(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

function base64ToBytes(data: string): Uint8Array {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return bytes;
}

export function createHubClient(transport: HubTransport, opts: HubClientOptions): HubClient {
  const authorized = (req: HubRequest, auth?: string): HubRequest => (auth === undefined ? req : { ...req, headers: { ...req.headers, authorization: `Bearer ${auth}` } });
  /** Maps non-2xx ErrorEnvelopes to HubApiError and validates success bodies against the schema. */
  function interpret<S extends TSchema>(schema: S, req: HubRequest, res: HubResponse): Static<S> {
    if (res.status < 200 || res.status >= 300) {
      if (Value.Check(ErrorEnvelope, res.body)) {
        const reason = (res.body.error as { reason?: unknown }).reason;
        const issues = (res.body as { issues?: unknown }).issues;
        throw new HubApiError(res.status, res.body.error.code, res.body.error.message, typeof reason === 'string' ? reason : undefined, Array.isArray(issues) && Value.Check(SaveSphereQueryIssues, issues) ? issues : undefined);
      }
      throw new HubProtocolError(`Hub returned HTTP ${res.status} without a valid error envelope`, res.status);
    }
    if (!Value.Check(schema, res.body)) throw new HubProtocolError(`Hub response for ${req.method} ${req.path} failed schema validation`, res.status);
    return res.body as Static<S>;
  }
  /** Sends a request, maps non-2xx ErrorEnvelopes to HubApiError and validates success bodies against the schema. */
  async function call<S extends TSchema>(schema: S, req: HubRequest, auth?: string): Promise<Static<S>> {
    return interpret(schema, req, await transport.request(authorized(req, auth)));
  }
  const queryOf = (entries: Record<string, string | number | boolean | undefined>): string => {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(entries)) if (value !== undefined) qs.set(key, String(value));
    const text = qs.toString();
    return text === '' ? '' : `?${text}`;
  };
  const seg = encodeURIComponent;

  const getBlob = async (pathOf: (sha256: string) => string, auth: Bearer, sha256: string, options?: { range?: { start: number; end?: number }; disposition?: SaveSphereBlobDisposition }): Promise<SaveSphereBlobPiece> => {
      const range = options?.range;
      if (range !== undefined && (!Number.isSafeInteger(range.start) || range.start < 0 || (range.end !== undefined && (!Number.isSafeInteger(range.end) || range.end < range.start)))) {
        throw new RangeError('A blob range needs 0 <= start <= end.');
      }
      const req: HubRequest = {
        method: 'GET', path: `${pathOf(sha256)}${queryOf({ disposition: options?.disposition })}`, responseType: 'bytes',
        headers: { ...(range === undefined ? {} : { range: `bytes=${range.start}-${range.end ?? ''}` }), ...(auth === undefined ? {} : { authorization: `Bearer ${auth}` }) },
      };
      const res = await transport.request(req);
      if (res.status < 200 || res.status >= 300) {
        if (Value.Check(SaveSphereErrorEnvelope, res.body)) {
          throw new HubApiError(res.status, res.body.error.code, res.body.error.message, res.body.error.reason);
        }
        throw new HubProtocolError(`Hub returned HTTP ${res.status} without a valid error envelope`, res.status);
      }
      if (!(res.body instanceof Uint8Array)) throw new HubProtocolError('The transport did not return the blob as bytes', res.status);
      const bytes = res.body;
      if (res.status === 200) return { status: 200, bytes, start: 0, end: bytes.length - 1, size: bytes.length };
      const match = res.status === 206 ? /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headerOf(res.headers, 'content-range') ?? '') : null;
      if (match === null) throw new HubProtocolError('The Hub answered a blob range without a valid Content-Range', res.status);
      const start = Number(match[1]);
      const end = Number(match[2]);
      const size = Number(match[3]);
      if (end < start || end >= size || bytes.length !== end - start + 1 || (range !== undefined && start !== range.start)) {
        throw new HubProtocolError('The blob piece does not match its Content-Range', res.status);
      }
      return { status: 206, bytes, start, end, size };
    };

  const guestExport = async (path: string): Promise<{ bytes: Uint8Array; fileName: string }> => {
    const res = await transport.request({ method: 'GET', path, responseType: 'bytes' });
    if (res.status < 200 || res.status >= 300) {
      if (Value.Check(ErrorEnvelope, res.body)) throw new HubApiError(res.status, res.body.error.code, res.body.error.message);
      throw new HubProtocolError(`Hub returned HTTP ${res.status} without a valid error envelope`, res.status);
    }
    if (!(res.body instanceof Uint8Array)) throw new HubProtocolError('The transport did not return the export as bytes', res.status);
    const named = /filename="([^"\\/\r\n]{1,200})"/.exec(headerOf(res.headers, 'content-disposition') ?? '')?.[1];
    return { bytes: res.body, fileName: named ?? 'shared-export.tar.gz' };
  };

  return {
    hello: () => call(HelloResponse, { method: 'GET', path: `${P}/hello` }),
    compatibility: (hello) => checkProtocolCompatibility(hello, { protocolVersion: opts.clientProtocol, minHubProtocol: opts.minHubProtocol }),
    bootstrap: (body) => call(BootstrapResponse, { method: 'POST', path: `${P}/bootstrap`, body }),
    tlsCertificates: () => call(TlsCertificatesResponse, { method: 'GET', path: `${P}/tls/certificates` }),

    signIn: (password) => call(SignInResponse, { method: 'POST', path: `${P}/auth/sign-in`, body: { password } }),
    currentSession: () => call(CurrentSessionResponse, { method: 'GET', path: `${P}/auth/session` }),
    recover: (recoveryCode, newPassword) => call(SignInResponse, { method: 'POST', path: `${P}/auth/recover`, body: { recoveryCode, newPassword } }),
    ownerReset: (resetToken, newPassword) => call(OwnerResetResponse, { method: 'POST', path: `${P}/owner/reset`, body: { resetToken, newPassword } }),

    enroll: (body) => call(EnrollResponse, { method: 'POST', path: `${P}/devices/enroll`, body }),
    deviceChallenge: (deviceId) => call(DeviceChallengeResponse, { method: 'POST', path: `${P}/auth/device/challenge`, body: { deviceId } }),
    deviceToken: (body) => call(DeviceTokenResponse, { method: 'POST', path: `${P}/auth/device/token`, body }),
    deviceSelf: (auth) => call(DeviceInfo, { method: 'GET', path: `${P}/devices/self` }, auth),
    updateDeviceSelf: (auth, body) => call(DeviceInfo, { method: 'PATCH', path: `${P}/devices/self`, body }, auth),
    unenrollSelf: (auth) => call(OkResponse, { method: 'POST', path: `${P}/devices/self/unenroll` }, auth),
    deviceRecoveryChallenge: (auth) => call(DeviceRecoveryChallengeResponse, { method: 'POST', path: `${P}/auth/device-recovery/challenge` }, auth),
    deviceRecover: (auth, body) => call(OkResponse, { method: 'POST', path: `${P}/auth/device-recovery`, body }, auth),
    ownerBearer: (auth, password) => call(OwnerBearerResponse, { method: 'POST', path: `${P}/auth/owner/bearer`, body: { password } }, auth),
    phoneOwnerSignIn: (auth, body) => call(PhoneOwnerSignInResponse, { method: 'POST', path: HUB_PHONE_OWNER_PATHS.signIn, body }, auth),
    phoneOwnerToken: (auth, secret) => call(PhoneOwnerTokenResponse, { method: 'POST', path: HUB_PHONE_OWNER_PATHS.token, body: { secret } }, auth),
    phoneOwnerStepUp: (auth, password) => call(PhoneOwnerStepUpResponse, { method: 'POST', path: HUB_PHONE_OWNER_PATHS.stepUp, body: { password } }, auth),
    phoneOwnerSignOut: (auth) => call(OkResponse, { method: 'POST', path: HUB_PHONE_OWNER_PATHS.signOut }, auth),
    listPhoneSignIns: (auth) => call(PhoneSignInListResponse, { method: 'GET', path: HUB_PHONE_OWNER_PATHS.list }, auth),
    revokePhoneSignIn: (auth, id) => call(OkResponse, { method: 'POST', path: `${HUB_PHONE_OWNER_PATHS.list}/${seg(id)}/revoke` }, auth),

    signOut: (auth) => call(OkResponse, { method: 'POST', path: `${P}/auth/sign-out` }, auth),
    listDevices: (auth) => call(DeviceListResponse, { method: 'GET', path: `${P}/devices` }, auth),
    createPairingCode: (auth, body) => call(PairingCodeResponse, { method: 'POST', path: `${P}/pairing-codes`, body: body ?? {} }, auth),
    renameDevice: (auth, id, displayName) => call(DeviceInfo, { method: 'PATCH', path: `${P}/devices/${seg(id)}`, body: { displayName } }, auth),
    revokeDevicePreview: (auth, id) => call(ConfirmPreview, { method: 'POST', path: `${P}/devices/${seg(id)}/revoke/preview` }, auth),
    revokeDevice: (auth, id, confirmToken) => call(OkResponse, { method: 'POST', path: `${P}/devices/${seg(id)}/revoke`, body: { confirmToken } }, auth),
    setRecoveryTrust: (auth, id, password, trusted) =>
      call(DeviceInfo, { method: 'PUT', path: `${P}/devices/${seg(id)}/recovery-trust`, body: { password, trusted } }, auth),
    listSessions: (auth) => call(SessionListResponse, { method: 'GET', path: `${P}/sessions` }, auth),
    revokeSession: (auth, id) => call(OkResponse, { method: 'DELETE', path: `${P}/sessions/${seg(id)}` }, auth),
    revokeAllPreview: (auth) => call(ConfirmPreview, { method: 'POST', path: `${P}/sessions/revoke-all/preview` }, auth),
    revokeAll: (auth, confirmToken) => call(OkResponse, { method: 'POST', path: `${P}/sessions/revoke-all`, body: { confirmToken } }, auth),
    diagnostics: (auth) => call(HubDiagnosticsReport, { method: 'GET', path: `${P}/diagnostics` }, auth),
    backupStatus: (auth) => call(BackupStatusResponse, { method: 'GET', path: `${P}/backup/status` }, auth),
    reachabilityEcho: (auth) => call(ReachabilityEchoResponse, { method: 'GET', path: `${P}/reachability/echo` }, auth),
    listSecurityAlerts: (auth) => call(SecurityAlertsResponse, { method: 'GET', path: `${P}/security/alerts` }, auth),
    markSecurityAlertsSeen: (auth, upToSeq) => call(OkResponse, { method: 'POST', path: `${P}/security/alerts/seen`, body: { upToSeq } }, auth),
    presence: (auth) => call(PresenceResponse, { method: 'GET', path: HUB_PRESENCE_PATH }, auth),
    listJobs: (auth) => call(HubJobsResponse, { method: 'GET', path: HUB_JOBS_PATH }, auth),
    queueStatus: (auth) => call(HubQueueStatusResponse, { method: 'GET', path: HUB_QUEUE_PATH }, auth),
    provisioningStatus: (auth) => call(HubProvisioningResponse, { method: 'GET', path: HUB_PROVISIONING_PATH }, auth),
    tunnelStatus: (auth) => call(HubTunnelStatusResponse, { method: 'GET', path: HUB_TUNNEL_PATH }, auth),
    listNotifications: (auth, options) => call(HubNotificationsResponse, { method: 'GET', path: `${HUB_NOTIFICATIONS_PATH}${options?.includeDismissed === true ? '?includeDismissed=true' : ''}` }, auth),
    markNotificationsRead: (auth, target) => call(OkResponse, { method: 'POST', path: `${HUB_NOTIFICATIONS_PATH}/read`, body: target }, auth),
    dismissNotification: (auth, id) => call(OkResponse, { method: 'POST', path: `${HUB_NOTIFICATIONS_PATH}/${seg(id)}/dismiss` }, auth),
    setNotificationsAccess: (auth, id, enabled) => call(DeviceInfo, { method: 'PUT', path: `${P}/devices/${seg(id)}/notifications-access`, body: { enabled } }, auth),
    listCollabRooms: (auth) => call(CollabRoomsResponse, { method: 'GET', path: HUB_COLLAB_ROOMS_PATH }, auth),
    createCollabRoom: (auth, name) => call(CollabRoom, { method: 'POST', path: HUB_COLLAB_ROOMS_PATH, body: { name } }, auth),
    keepCollabRoom: (auth, roomId, title) => call(KeepCollabRoomResponse, { method: 'POST', path: `${HUB_COLLAB_ROOMS_PATH}/${seg(roomId)}/keep`, body: { title } }, auth),
    listCollabDocuments: (auth) => call(CollabDocumentsResponse, { method: 'GET', path: HUB_COLLAB_DOCUMENTS_PATH }, auth),
    deleteCollabDocument: (auth, id) => call(OkResponse, { method: 'DELETE', path: `${HUB_COLLAB_DOCUMENTS_PATH}/${seg(id)}` }, auth),
    listCollabHistory: (auth, doc) => call(CollabHistoryResponse, { method: 'GET', path: `${HUB_COLLAB_HISTORY_PATH}?${new URLSearchParams({ doc }).toString()}` }, auth),
    getCollabSnapshot: (auth, id) => call(CollabSnapshotResponse, { method: 'GET', path: `${HUB_COLLAB_HISTORY_PATH}/${seg(id)}` }, auth),
    restoreCollabSnapshot: (auth, id) => call(CollabRestoreResponse, { method: 'POST', path: `${HUB_COLLAB_HISTORY_PATH}/${seg(id)}/restore` }, auth),
    listAudit: (auth, query) => {
      const qs: string[] = [];
      if (query?.beforeSeq !== undefined) qs.push(`beforeSeq=${query.beforeSeq}`);
      if (query?.limit !== undefined) qs.push(`limit=${query.limit}`);
      return call(AuditListResponse, { method: 'GET', path: `${P}/audit${qs.length > 0 ? `?${qs.join('&')}` : ''}` }, auth);
    },
    recoveryCodesPreview: (auth) => call(ConfirmPreview, { method: 'POST', path: `${P}/owner/recovery-codes/preview` }, auth),
    regenerateRecoveryCodes: (auth, confirmToken) => call(RecoveryCodesResponse, { method: 'POST', path: `${P}/owner/recovery-codes`, body: { confirmToken } }, auth),
    changePassword: (auth, currentPassword, newPassword) => call(ChangePasswordResponse, { method: 'POST', path: `${P}/owner/password`, body: { currentPassword, newPassword } }, auth),
    stepUp: (auth, password) => call(StepUpResponse, { method: 'POST', path: `${P}/auth/step-up`, body: { password } }, auth),

    oidcStatus: () => call(OidcStatusResponse, { method: 'GET', path: HUB_OIDC_PATHS.status }),
    oidcStart: (returnTo) => call(OidcStartResponse, { method: 'POST', path: HUB_OIDC_PATHS.start, body: returnTo === undefined ? {} : { returnTo } }),
    oidcLinkStart: (returnTo) => call(OidcStartResponse, { method: 'POST', path: HUB_OIDC_PATHS.linkStart, body: returnTo === undefined ? {} : { returnTo } }),
    oidcLinkComplete: (linkToken) => call(OidcLinkCompleteResponse, { method: 'POST', path: HUB_OIDC_PATHS.linkComplete, body: { linkToken } }),
    listOidcAccounts: (auth) => call(OidcAccountsResponse, { method: 'GET', path: HUB_OIDC_PATHS.accounts }, auth),
    unlinkOidcPreview: (auth, accountId) => call(OidcUnlinkPreview, { method: 'POST', path: HUB_OIDC_PATHS.unlinkPreview, body: { accountId } }, auth),
    unlinkOidc: (auth, accountId, confirmToken) => call(OkResponse, { method: 'POST', path: HUB_OIDC_PATHS.unlink, body: { accountId, confirmToken } }, auth),

    guestInviteStart: (inviteToken) => call(GuestStartResponse, { method: 'POST', path: HUB_GUEST_PATHS.inviteStart, body: { inviteToken } }),
    guestSignInStart: () => call(GuestStartResponse, { method: 'POST', path: HUB_GUEST_PATHS.signInStart, body: {} }),
    guestSession: () => call(GuestSessionResponse, { method: 'GET', path: HUB_GUEST_PATHS.session }),
    guestSignOut: () => call(OkResponse, { method: 'POST', path: HUB_GUEST_PATHS.signOut }),
    guestShares: () => call(SaveSphereGuestSharesResponse, { method: 'GET', path: HUB_GUEST_VIEW_PATHS.shares }),
    guestShare: (shareId) => call(SaveSphereGuestShareResponse, { method: 'GET', path: guestSharePath(shareId) }),
    guestShareItems: (shareId, query) => {
      const qs = new URLSearchParams();
      if (query?.notebookId !== undefined) qs.set('notebookId', query.notebookId);
      if (query?.cursor !== undefined) qs.set('cursor', query.cursor);
      if (query?.limit !== undefined) qs.set('limit', String(query.limit));
      const search = qs.toString();
      return call(SaveSphereGuestItemsResponse, { method: 'GET', path: `${guestShareItemsPath(shareId)}${search === '' ? '' : `?${search}`}` });
    },
    guestItem: (itemId) => call(SaveSphereGuestItemResponse, { method: 'GET', path: guestItemPath(itemId) }),
    guestItemDocument: (itemId, docId) => call(SaveSphereGuestDocumentResponse, { method: 'GET', path: `${guestItemDocumentPath(itemId)}${docId === undefined ? '' : `?${new URLSearchParams({ docId }).toString()}`}` }),
    guestSearch: (query) => call(SaveSphereGuestSearchResponse, { method: 'GET', path: `${HUB_GUEST_CONTENT_PATHS.search}${queryOf({ q: query.q, shareId: query.shareId, cursor: query.cursor, limit: query.limit })}` }),
    guestAttachments: (itemId) => call(SaveSphereGuestAttachmentsResponse, { method: 'GET', path: guestAttachmentsPath(itemId) }),
    guestAttachment: (itemId, attachmentId, options) => getBlob((id) => guestAttachmentPath(itemId, id), undefined, attachmentId, options),
    guestExportItem: (itemId) => guestExport(guestItemExportPath(itemId)),
    guestExportShare: (shareId) => guestExport(guestShareExportPath(shareId)),
    guestHistory: (itemId, query) => call(SaveSphereGuestHistoryResponse, { method: 'GET', path: `${guestHistoryPath(itemId)}${queryOf({ cursor: query?.cursor, limit: query?.limit })}` }),
    guestHistoryVersion: (itemId, versionId) => call(SaveSphereGuestVersionResponse, { method: 'GET', path: guestVersionPath(itemId, versionId) }),
    guestCreateItem: (notebookId, body) => call(SaveSphereGuestItemWriteResponse, { method: 'POST', path: guestNotebookItemsPath(notebookId), body }),
    guestCreateNotebook: (notebookId, name) => call(SaveSphereGuestNotebookWriteResponse, { method: 'POST', path: guestNestedNotebooksPath(notebookId), body: { name } }),
    guestRenameNotebook: (notebookId, name) => call(SaveSphereGuestNotebookWriteResponse, { method: 'PATCH', path: guestNotebookPath(notebookId), body: { name } }),
    guestRenameItem: (itemId, title) => call(SaveSphereGuestItemWriteResponse, { method: 'PATCH', path: guestItemPath(itemId), body: { title } }),
    guestTrashItem: (itemId) => call(OkResponse, { method: 'POST', path: guestItemTrashPath(itemId) }),
    guestRestoreItem: (itemId) => call(OkResponse, { method: 'POST', path: guestItemRestorePath(itemId) }),
    guestShareTrash: (shareId, query) => call(SaveSphereGuestItemsResponse, { method: 'GET', path: `${guestShareTrashPath(shareId)}${queryOf({ cursor: query?.cursor, limit: query?.limit })}` }),
    guestMoveItem: (itemId, body) => call(OkResponse, { method: 'POST', path: guestItemMovePath(itemId), body }),
    guestAddTag: (itemId, name) => call(SaveSphereGuestTagsResponse, { method: 'POST', path: guestItemTagsPath(itemId), body: { name } }),
    guestRemoveTag: (itemId, name) => call(SaveSphereGuestTagsResponse, { method: 'POST', path: guestItemTagRemovePath(itemId), body: { name } }),
    guestUpdateTask: (itemId, body) => call(SaveSphereGuestTaskWriteResponse, { method: 'PATCH', path: guestItemTaskPath(itemId), body }),
    guestCompleteTask: (itemId) => call(SaveSphereGuestTaskWriteResponse, { method: 'POST', path: guestItemTaskCompletePath(itemId) }),
    guestCommentThreads: (itemId) => call(SaveSphereCommentThreadsResponse, { method: 'GET', path: guestCommentThreadsPath(itemId) }),
    guestCreateCommentThread: (itemId, body) => call(SaveSphereCommentThreadResponse, { method: 'POST', path: guestCommentThreadsPath(itemId), body }),
    guestReplyToCommentThread: (itemId, threadId, text) => call(SaveSphereCommentThreadResponse, { method: 'POST', path: guestCommentRepliesPath(itemId, threadId), body: { body: text } }),
    guestResolveCommentThread: (itemId, threadId, resolved) => call(SaveSphereCommentThreadResponse, { method: 'POST', path: (resolved ? guestCommentResolvePath : guestCommentReopenPath)(itemId, threadId) }),
    guestEditComment: (itemId, commentId, text) => call(SaveSphereCommentThreadResponse, { method: 'PATCH', path: guestCommentPath(itemId, commentId), body: { body: text } }),
    guestDeleteComment: (itemId, commentId) => call(SaveSphereCommentDeleteResponse, { method: 'DELETE', path: guestCommentPath(itemId, commentId) }),
    saveSphereCommentThreads: (auth, itemId) => call(SaveSphereCommentThreadsResponse, { method: 'GET', path: saveSphereCommentThreadsPath(itemId) }, auth),
    saveSphereCreateCommentThread: (auth, itemId, body) => call(SaveSphereCommentThreadResponse, { method: 'POST', path: saveSphereCommentThreadsPath(itemId), body }, auth),
    saveSphereReplyToCommentThread: (auth, itemId, threadId, text) => call(SaveSphereCommentThreadResponse, { method: 'POST', path: saveSphereCommentRepliesPath(itemId, threadId), body: { body: text } }, auth),
    saveSphereResolveCommentThread: (auth, itemId, threadId, resolved) => call(SaveSphereCommentThreadResponse, { method: 'POST', path: (resolved ? saveSphereCommentResolvePath : saveSphereCommentReopenPath)(itemId, threadId) }, auth),
    saveSphereEditComment: (auth, itemId, commentId, text) => call(SaveSphereCommentThreadResponse, { method: 'PATCH', path: saveSphereCommentPath(itemId, commentId), body: { body: text } }, auth),
    saveSphereDeleteComment: (auth, itemId, commentId) => call(SaveSphereCommentDeleteResponse, { method: 'DELETE', path: saveSphereCommentPath(itemId, commentId) }, auth),
    guestItemProperties: (itemId) => call(SaveSphereGuestEditablePropertiesResponse, { method: 'GET', path: guestItemPropertiesPath(itemId) }),
    guestSetItemProperty: (itemId, body) => call(SaveSphereGuestPropertyResponse, { method: 'PATCH', path: guestItemPropertiesPath(itemId), body }),
    guestAddAttachment: (itemId, uploadId) => call(SaveSphereGuestAttachResponse, { method: 'POST', path: guestAttachmentsPath(itemId), body: { uploadId } }),
    guestEnsureAnnotationLayer: (itemId, attachmentId) => call(SaveSphereGuestAnnotationLayerResponse, { method: 'POST', path: guestAnnotationLayerPath(itemId, attachmentId) }),
    guestCreateUpload: (body) => call(UploadSession, { method: 'POST', path: HUB_GUEST_UPLOADS_PATH, body }),
    guestUploadStatus: (id) => call(UploadSession, { method: 'GET', path: guestUploadPath(id) }),
    guestPutUploadChunk: (id, index, bytes, options) =>
      call(UploadChunkResponse, {
        method: 'PUT', path: guestUploadChunkPath(id, index), rawBody: bytes,
        headers: { 'content-type': UPLOAD_CONTENT_TYPE, ...(options?.sha256 === undefined ? {} : { [UPLOAD_CHUNK_HASH_HEADER]: options.sha256 }) },
      }),
    guestCompleteUpload: (id) => call(Type.Union([UploadCompleteResponse, UploadSession]), { method: 'POST', path: guestUploadCompletePath(id) }),
    guestAbortUpload: (id) => call(OkResponse, { method: 'DELETE', path: guestUploadPath(id) }),
    saveSphereSharingState: (auth) => call(SaveSphereSharingState, { method: 'GET', path: HUB_SAVESPHERE_SHARING_PATH }, auth),
    saveSphereUpdateSharingSettings: (auth, body) => call(SaveSphereSharingState, { method: 'PATCH', path: HUB_SAVESPHERE_SHARING_PATH, body }, auth),
    saveSphereSetSharingPaused: (auth, paused) => call(SaveSphereSharingPauseResponse, { method: 'POST', path: HUB_SAVESPHERE_SHARING_PAUSE_PATH, body: { paused } }, auth),
    saveSphereTreatAsMine: (auth, body) => call(OkResponse, { method: 'POST', path: HUB_SAVESPHERE_TREAT_AS_MINE_PATH, body }, auth),
    saveSphereShareOverview: (auth) => call(SaveSphereShareOverviewResponse, { method: 'GET', path: HUB_SAVESPHERE_SHARING_OVERVIEW_PATH }, auth),
    saveSphereShareMarks: (auth, body) => call(SaveSphereShareMarksResponse, { method: 'POST', path: HUB_SAVESPHERE_SHARE_MARKS_PATH, body }, auth),
    saveSphereInviteMail: (auth) => call(SaveSphereInviteMailState, { method: 'GET', path: HUB_SAVESPHERE_INVITE_MAIL_PATH }, auth),
    saveSphereSetInviteMail: (auth, body) => call(SaveSphereInviteMailState, { method: 'PUT', path: HUB_SAVESPHERE_INVITE_MAIL_PATH, body }, auth),
    saveSpherePublicLinkCandidates: (auth, body) => call(SaveSphereShareCandidatesResponse, { method: 'POST', path: HUB_SAVESPHERE_PUBLIC_LINK_CANDIDATES_PATH, body }, auth),
    saveSphereListPublicLinks: (auth, query) => call(SaveSpherePublicLinksResponse, { method: 'GET', path: `${HUB_SAVESPHERE_PUBLIC_LINKS_PATH}${queryOf({ includeRevoked: query?.includeRevoked })}` }, auth),
    saveSphereGetPublicLink: (auth, linkId) => call(SaveSpherePublicLink, { method: 'GET', path: saveSpherePublicLinkPath(linkId) }, auth),
    saveSphereCreatePublicLink: (auth, body) => call(SaveSpherePublicLinkCreateResponse, { method: 'POST', path: HUB_SAVESPHERE_PUBLIC_LINKS_PATH, body }, auth),
    saveSphereUpdatePublicLink: (auth, linkId, body) => call(SaveSpherePublicLink, { method: 'PATCH', path: saveSpherePublicLinkPath(linkId), body }, auth),
    saveSphereRevokePublicLink: (auth, linkId) => call(SaveSpherePublicLink, { method: 'POST', path: saveSpherePublicLinkRevokePath(linkId) }, auth),
    saveSpherePublicLinkAccess: (auth, linkId) => call(SaveSpherePublicLinkAccessResponse, { method: 'GET', path: saveSpherePublicLinkAccessPath(linkId) }, auth),
    publicLinkOpen: (token, password) => call(PublicLinkOpenResponse, { method: 'POST', path: HUB_PUBLIC_PATHS.open, body: { token, ...(password === undefined ? {} : { password }) } }),
    publicLinkVisit: (linkId) => call(PublicLinkVisit, { method: 'GET', path: publicLinkVisitPath(linkId) }),
    publicLinkShare: (linkId) => call(PublicLinkShareResponse, { method: 'GET', path: publicLinkSharePath(linkId) }),
    publicLinkItems: (linkId, query) => call(PublicLinkItemsResponse, { method: 'GET', path: `${publicLinkItemsPath(linkId)}${queryOf({ notebookId: query?.notebookId, cursor: query?.cursor, limit: query?.limit })}` }),
    publicLinkItem: (linkId, itemId) => call(PublicLinkItemResponse, { method: 'GET', path: publicLinkItemPath(linkId, itemId) }),
    publicLinkDocument: (linkId, itemId, docId) => call(SaveSphereGuestDocumentResponse, { method: 'GET', path: `${publicLinkDocumentPath(linkId, itemId)}${queryOf({ docId })}` }),
    publicLinkAttachments: (linkId, itemId) => call(PublicLinkAttachmentsResponse, { method: 'GET', path: publicLinkAttachmentsPath(linkId, itemId) }),
    publicLinkAttachment: (linkId, itemId, attachmentId, options) => getBlob((id) => publicLinkAttachmentPath(linkId, itemId, id), undefined, attachmentId, options),
    saveSphereListShares: (auth, query) => call(SaveSphereSharesResponse, { method: 'GET', path: `${HUB_SAVESPHERE_SHARES_PATH}${queryOf({ targetKind: query?.targetKind, targetId: query?.targetId, guestId: query?.guestId, includeRevoked: query?.includeRevoked })}` }, auth),
    saveSphereGetShare: (auth, shareId) => call(SaveSphereShare, { method: 'GET', path: saveSphereSharePath(shareId) }, auth),
    saveSphereCreateShare: (auth, body) => call(SaveSphereShare, { method: 'POST', path: HUB_SAVESPHERE_SHARES_PATH, body }, auth),
    saveSphereUpdateShare: (auth, shareId, body) => call(SaveSphereShare, { method: 'PATCH', path: saveSphereSharePath(shareId), body }, auth),
    saveSphereRevokeShare: (auth, shareId) => call(SaveSphereShare, { method: 'POST', path: saveSphereShareRevokePath(shareId) }, auth),
    saveSphereShareCandidates: (auth, body) => call(SaveSphereShareCandidatesResponse, { method: 'POST', path: HUB_SAVESPHERE_SHARE_CANDIDATES_PATH, body }, auth),
    saveSphereAddShareMembers: (auth, shareId, guestIds) => call(SaveSphereShare, { method: 'POST', path: saveSphereShareMembersPath(shareId), body: { guestIds } }, auth),
    saveSphereRemoveShareMember: (auth, shareId, guestId) => call(SaveSphereShare, { method: 'DELETE', path: saveSphereShareMemberPath(shareId, guestId) }, auth),
    saveSphereAddShareItems: (auth, shareId, itemIds) => call(SaveSphereShare, { method: 'POST', path: saveSphereShareItemsPath(shareId), body: { itemIds } }, auth),
    saveSphereRemoveShareItem: (auth, shareId, itemId) => call(SaveSphereShare, { method: 'DELETE', path: saveSphereShareItemPath(shareId, itemId) }, auth),
    saveSphereListSharePresets: (auth) => call(SaveSphereSharePresetsResponse, { method: 'GET', path: HUB_SAVESPHERE_SHARE_PRESETS_PATH }, auth),
    saveSphereCreateSharePreset: (auth, body) => call(SaveSphereSharePreset, { method: 'POST', path: HUB_SAVESPHERE_SHARE_PRESETS_PATH, body }, auth),
    saveSphereUpdateSharePreset: (auth, presetId, body) => call(SaveSphereSharePreset, { method: 'PATCH', path: saveSphereSharePresetPath(presetId), body }, auth),
    saveSphereDeleteSharePreset: (auth, presetId) => call(OkResponse, { method: 'DELETE', path: saveSphereSharePresetPath(presetId) }, auth),
    saveSphereListGuests: (auth) => call(SaveSphereGuestsResponse, { method: 'GET', path: HUB_SAVESPHERE_GUESTS_PATH }, auth),
    saveSphereInviteGuest: (auth, body) => call(SaveSphereGuestInviteCreateResponse, { method: 'POST', path: HUB_SAVESPHERE_GUEST_INVITES_PATH, body }, auth),
    saveSphereRevokeGuestInvite: (auth, inviteId) => call(SaveSphereGuestInviteRevokeResponse, { method: 'POST', path: saveSphereGuestInviteRevokePath(inviteId) }, auth),
    saveSphereRevokeGuest: (auth, guestId) => call(SaveSphereGuestRevokeResponse, { method: 'POST', path: saveSphereGuestRevokePath(guestId) }, auth),
    saveSphereListGuestSessions: (auth, guestId) => call(SaveSphereGuestSessionsResponse, { method: 'GET', path: saveSphereGuestSessionsPath(guestId) }, auth),
    saveSphereRevokeGuestSessions: (auth, guestId) => call(SaveSphereGuestSessionsRevokeResponse, { method: 'POST', path: saveSphereGuestSessionsRevokePath(guestId) }, auth),
    saveSphereRevokeGuestSession: (auth, guestId, sessionId) => call(SaveSphereGuestSessionsRevokeResponse, { method: 'DELETE', path: saveSphereGuestSessionPath(guestId, sessionId) }, auth),

    listIngestTokens: (auth) => call(IngestTokenListResponse, { method: 'GET', path: HUB_INGEST_PATHS.tokens }, auth),
    createIngestToken: (auth, body) => call(IngestTokenCreateResponse, { method: 'POST', path: HUB_INGEST_PATHS.tokens, body }, auth),
    revokeIngestTokenPreview: (auth, id) => call(IngestTokenRevokePreview, { method: 'POST', path: ingestRevokePreviewPath(id) }, auth),
    revokeIngestToken: (auth, id, confirmToken) => call(OkResponse, { method: 'POST', path: ingestRevokePath(id), body: { confirmToken } }, auth),
    ingestPing: (token) => call(IngestPingResponse, { method: 'GET', path: HUB_INGEST_PATHS.ping }, token),

    createUpload: (auth, body) => call(UploadSession, { method: 'POST', path: HUB_UPLOADS_PATH, body }, auth),
    listOpenUploads: (auth) => call(UploadOpenSessionsResponse, { method: 'GET', path: HUB_UPLOADS_PATH }, auth),
    uploadStatus: (auth, id) => call(UploadSession, { method: 'GET', path: uploadPath(id) }, auth),
    putUploadChunk: (auth, id, index, bytes, options) =>
      call(UploadChunkResponse, {
        method: 'PUT', path: uploadChunkPath(id, index), rawBody: bytes,
        headers: { 'content-type': UPLOAD_CONTENT_TYPE, ...(options?.sha256 === undefined ? {} : { [UPLOAD_CHUNK_HASH_HEADER]: options.sha256 }) },
      }, auth),
    completeUpload: (auth, id) => call(Type.Union([UploadCompleteResponse, UploadSession]), { method: 'POST', path: uploadCompletePath(id) }, auth),
    abortUpload: (auth, id) => call(OkResponse, { method: 'DELETE', path: uploadPath(id) }, auth),

    saveSphereCapture: (auth, envelope) => call(SaveSphereCaptureResponse, { method: 'POST', path: HUB_SAVESPHERE_CAPTURE_PATH, body: envelope }, auth),
    ingestCapture: (token, envelope) => call(SaveSphereCaptureResponse, { method: 'POST', path: HUB_INGEST_PATHS.captures, body: envelope }, token),
    ingestCreateUpload: (token, body) => call(UploadSession, { method: 'POST', path: HUB_INGEST_PATHS.uploads, body }, token),
    ingestUploadStatus: (token, id) => call(UploadSession, { method: 'GET', path: ingestUploadPath(id) }, token),
    ingestPutUploadChunk: (token, id, index, bytes, options) =>
      call(UploadChunkResponse, {
        method: 'PUT', path: ingestUploadChunkPath(id, index), rawBody: bytes,
        headers: { 'content-type': UPLOAD_CONTENT_TYPE, ...(options?.sha256 === undefined ? {} : { [UPLOAD_CHUNK_HASH_HEADER]: options.sha256 }) },
      }, token),
    ingestCompleteUpload: (token, id) => call(Type.Union([UploadCompleteResponse, UploadSession]), { method: 'POST', path: ingestUploadCompletePath(id) }, token),
    ingestAbortUpload: (token, id) => call(OkResponse, { method: 'DELETE', path: ingestUploadPath(id) }, token),
    getIngestOrigins: (auth) => call(IngestOriginsResponse, { method: 'GET', path: HUB_INGEST_PATHS.origins }, auth),
    setIngestOrigins: (auth, origins) => call(IngestOriginsResponse, { method: 'PUT', path: HUB_INGEST_PATHS.origins, body: { origins } }, auth),

    standbyRepositories: (auth) => call(StandbyRepositoriesResponse, { method: 'GET', path: HUB_STANDBY_PATHS.repositories }, auth),
    listStandbyObjects: (auth, destinationId, query) => {
      const qs = new URLSearchParams();
      if (query?.prefix !== undefined) qs.set('prefix', query.prefix);
      if (query?.after !== undefined) qs.set('after', query.after);
      if (query?.limit !== undefined) qs.set('limit', String(query.limit));
      const search = qs.toString();
      return call(StandbyObjectsResponse, { method: 'GET', path: `${standbyObjectsPath(destinationId)}${search === '' ? '' : `?${search}`}` }, auth);
    },
    getStandbyObject: async (auth, destinationId, name, range) => {
      if (range !== undefined && (!Number.isSafeInteger(range.start) || range.start < 0 || (range.end !== undefined && (!Number.isSafeInteger(range.end) || range.end < range.start)))) {
        throw new RangeError('A standby range needs 0 <= start <= end.');
      }
      const req: HubRequest = {
        method: 'GET', path: standbyObjectPath(destinationId, name), responseType: 'bytes',
        headers: { ...(range === undefined ? {} : { range: `bytes=${range.start}-${range.end ?? ''}` }), ...(auth === undefined ? {} : { authorization: `Bearer ${auth}` }) },
      };
      const res = await transport.request(req);
      if (res.status < 200 || res.status >= 300) {
        if (Value.Check(ErrorEnvelope, res.body)) throw new HubApiError(res.status, res.body.error.code, res.body.error.message);
        throw new HubProtocolError(`Hub returned HTTP ${res.status} without a valid error envelope`, res.status);
      }
      if (!(res.body instanceof Uint8Array)) throw new HubProtocolError('The transport did not return the standby object as bytes', res.status);
      const bytes = res.body;
      if (res.status === 200) return { status: 200, bytes, start: 0, end: bytes.length - 1, size: bytes.length };
      const match = res.status === 206 ? /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headerOf(res.headers, 'content-range') ?? '') : null;
      if (match === null) throw new HubProtocolError('The Hub answered a standby range without a valid Content-Range', res.status);
      const start = Number(match[1]);
      const end = Number(match[2]);
      const size = Number(match[3]);
      if (end < start || end >= size || bytes.length !== end - start + 1 || (range !== undefined && start !== range.start)) {
        throw new HubProtocolError('The standby piece does not match its Content-Range', res.status);
      }
      return { status: 206, bytes, start, end, size };
    },

    saveSphereCreateItem: (auth, body) => call(SaveSphereItem, { method: 'POST', path: HUB_SAVESPHERE_PATHS.items, body }, auth),
    saveSphereCreateCanvas: (auth, body) => call(SaveSphereItem, { method: 'POST', path: HUB_SAVESPHERE_PATHS.canvases, body: body ?? {} }, auth),
    saveSphereListItems: (auth, options) => call(SaveSphereItemPage, { method: 'GET', path: `${HUB_SAVESPHERE_PATHS.items}${queryOf({ ...options })}` }, auth),
    saveSphereSearch: (auth, q, options) => call(SaveSphereSearchResponse, { method: 'GET', path: `${HUB_SAVESPHERE_SEARCH_PATH}${queryOf({ q, ...options })}` }, auth),
    saveSphereGetItem: (auth, id) => call(SaveSphereItem, { method: 'GET', path: saveSphereItemPath(id) }, auth),
    saveSphereUpdateItem: async (auth, id, body) => {
      const req: HubRequest = { method: 'PATCH', path: saveSphereItemPath(id), body };
      const res = await transport.request(authorized(req, auth));
      if (res.status === 409 && Value.Check(SaveSphereErrorEnvelope, res.body) && res.body.error.reason === 'revision-conflict' && res.body.outcome !== undefined) return res.body.outcome;
      return interpret(SaveSphereItemUpdateResult, req, res);
    },
    saveSphereTrashItem: (auth, id) => call(SaveSphereItem, { method: 'POST', path: saveSphereItemTrashPath(id) }, auth),
    saveSphereRestoreItem: (auth, id) => call(SaveSphereItem, { method: 'POST', path: saveSphereItemRestorePath(id) }, auth),
    saveSphereResolveItemReview: (auth, id) => call(SaveSphereItem, { method: 'POST', path: saveSphereItemResolveReviewPath(id) }, auth),
    saveSphereListNeedsReview: (auth, page) => call(SaveSphereItemPage, { method: 'GET', path: `${HUB_SAVESPHERE_PATHS.needsReview}${queryOf({ limit: page?.limit, cursor: page?.cursor })}` }, auth),
    saveSphereAddItemTag: (auth, id, name) => call(SaveSphereTagAddedResponse, { method: 'POST', path: saveSphereItemTagsPath(id), body: { name } }, auth),
    saveSphereRemoveItemTag: (auth, id, name) => call(SaveSphereTagRemovedResponse, { method: 'DELETE', path: saveSphereItemTagPath(id, name) }, auth),
    saveSphereCreateCollection: (auth, body) => call(SaveSphereCollection, { method: 'POST', path: HUB_SAVESPHERE_PATHS.collections, body }, auth),
    saveSphereListCollections: (auth, options) => call(SaveSphereCollectionsResponse, { method: 'GET', path: `${HUB_SAVESPHERE_PATHS.collections}${queryOf({ includeTrashed: options?.includeTrashed })}` }, auth),
    saveSphereCollectionTree: (auth, options) => call(SaveSphereCollectionTreeResponse, { method: 'GET', path: `${HUB_SAVESPHERE_PATHS.collectionsTree}${queryOf({ includeTrashed: options?.includeTrashed })}` }, auth),
    saveSphereUpdateCollection: (auth, id, body) => call(SaveSphereCollection, { method: 'PATCH', path: saveSphereCollectionPath(id), body }, auth),
    saveSphereReorderCollections: (auth, body) => call(SaveSphereCollectionsResponse, { method: 'POST', path: HUB_SAVESPHERE_PATHS.collectionsReorder, body }, auth),
    saveSphereTrashCollection: (auth, id) => call(SaveSphereCollection, { method: 'POST', path: saveSphereCollectionTrashPath(id) }, auth),
    saveSphereRestoreCollection: (auth, id) => call(SaveSphereCollection, { method: 'POST', path: saveSphereCollectionRestorePath(id) }, auth),
    saveSphereListCollectionItems: (auth, id, options) => call(SaveSphereItemPage, { method: 'GET', path: `${saveSphereCollectionItemsPath(id)}${queryOf({ ...options })}` }, auth),
    saveSphereAddCollectionItem: (auth, id, itemId) => call(SaveSphereMembershipAddedResponse, { method: 'PUT', path: saveSphereCollectionItemPath(id, itemId) }, auth),
    saveSphereRemoveCollectionItem: (auth, id, itemId) => call(SaveSphereMembershipRemovedResponse, { method: 'DELETE', path: saveSphereCollectionItemPath(id, itemId) }, auth),
    saveSphereListTags: (auth) => call(SaveSphereTagsResponse, { method: 'GET', path: HUB_SAVESPHERE_PATHS.tags }, auth),
    saveSphereRenameTag: (auth, id, name) => call(SaveSphereTag, { method: 'PATCH', path: saveSphereTagPath(id), body: { name } }, auth),
    saveSphereMergeTags: (auth, sourceId, targetId) => call(SaveSphereTagMergeResponse, { method: 'POST', path: saveSphereTagMergePath(sourceId), body: { targetId } }, auth),
    saveSphereCreateLink: (auth, body) => call(SaveSphereLink, { method: 'POST', path: HUB_SAVESPHERE_PATHS.links, body }, auth),
    saveSphereUpdateLink: (auth, id, label) => call(SaveSphereLink, { method: 'PATCH', path: saveSphereLinkPath(id), body: { label } }, auth),
    saveSphereDeleteLink: (auth, id) => call(OkResponse, { method: 'DELETE', path: saveSphereLinkPath(id) }, auth),
    saveSphereListItemLinks: (auth, id) => call(SaveSphereLinksResponse, { method: 'GET', path: saveSphereItemLinksPath(id) }, auth),
    saveSphereListBacklinks: (auth, id, query) => call(SaveSphereBacklinksResponse, { method: 'GET', path: `${saveSphereItemBacklinksPath(id)}${queryOf({ ...query })}` }, auth),
    saveSphereReadFeed: (auth, query) => call(SaveSphereFeedResponse, { method: 'GET', path: `${HUB_SAVESPHERE_PATHS.feed}${queryOf({ afterSeq: query?.afterSeq, limit: query?.limit })}` }, auth),
    saveSphereGetDoc: (auth, id, docId) => call(SaveSphereDocStateResponse, { method: 'GET', path: `${savesphereItemDocPath(id)}${queryOf({ docId })}` }, auth),
    saveSpherePushDocUpdates: (auth, id, updates, docId) => call(SaveSphereDocPushResponse, { method: 'POST', path: `${savesphereItemDocUpdatesPath(id)}${queryOf({ docId })}`, body: { updates: updates.map((update) => ({ update })) } }, auth),
    saveSpherePullDocUpdates: (auth, id, query) => call(SaveSphereDocPullResponse, { method: 'GET', path: `${savesphereItemDocUpdatesPath(id)}${queryOf({ docId: query?.docId, afterSeq: query?.afterSeq, limit: query?.limit })}` }, auth),
    saveSphereAddAttachment: (auth, itemId, body) => call(SaveSphereAttachment, { method: 'POST', path: saveSphereItemAttachmentsPath(itemId), body }, auth),
    saveSphereListAttachments: (auth, itemId, options) => call(SaveSphereAttachmentsResponse, { method: 'GET', path: `${saveSphereItemAttachmentsPath(itemId)}${queryOf({ trashed: options?.trashed })}` }, auth),
    saveSphereEnsureAnnotationLayer: (auth, itemId, attachmentId) => call(SaveSphereAnnotationLayer, { method: 'POST', path: saveSphereAnnotationLayerPath(itemId, attachmentId) }, auth),
    saveSphereExportAnnotatedPdf: (auth, itemId, attachmentId, body) => call(SaveSpherePdfExportStatus, { method: 'POST', path: saveSpherePdfExportPath(itemId, attachmentId), body: body ?? {} }, auth),
    saveSphereGetPdfExport: (auth, itemId, attachmentId, jobId) => call(SaveSpherePdfExportStatus, { method: 'GET', path: saveSpherePdfExportJobPath(itemId, attachmentId, jobId) }, auth),
    saveSphereTrashAttachment: (auth, itemId, attachmentId) => call(SaveSphereAttachment, { method: 'POST', path: saveSphereAttachmentTrashPath(itemId, attachmentId) }, auth),
    saveSphereRestoreAttachment: (auth, itemId, attachmentId) => call(SaveSphereAttachment, { method: 'POST', path: saveSphereAttachmentRestorePath(itemId, attachmentId) }, auth),
    saveSphereListHistory: (auth, itemId, query) => call(SaveSphereHistoryResponse, { method: 'GET', path: `${saveSphereItemHistoryPath(itemId)}${queryOf({ limit: query?.limit, cursor: query?.cursor })}` }, auth),
    saveSphereCompareVersions: (auth, itemId, from, to) => call(SaveSphereHistoryCompareResponse, { method: 'GET', path: `${saveSphereItemHistoryComparePath(itemId)}${queryOf({ from, to })}` }, auth),
    saveSphereNameVersion: (auth, itemId, body) => call(SaveSphereHistoryVersion, { method: 'POST', path: saveSphereItemNamedVersionPath(itemId), body }, auth),
    saveSphereRestoreVersion: (auth, itemId, versionId) => call(SaveSphereHistoryRestoreResponse, { method: 'POST', path: saveSphereItemVersionRestorePath(itemId, versionId) }, auth),
    saveSphereGetHistorySettings: (auth) => call(SaveSphereHistorySettings, { method: 'GET', path: HUB_SAVESPHERE_HISTORY_SETTINGS_PATH }, auth),
    saveSphereUpdateHistorySettings: (auth, body) => call(SaveSphereHistorySettings, { method: 'PUT', path: HUB_SAVESPHERE_HISTORY_SETTINGS_PATH, body }, auth),
    saveSphereGetBookmark: (auth, itemId) => call(SaveSphereBookmarkView, { method: 'GET', path: saveSphereBookmarkPath(itemId) }, auth),
    saveSphereRefetchBookmark: (auth, itemId) => call(SaveSphereBookmarkRefetchResponse, { method: 'POST', path: saveSphereBookmarkRefetchPath(itemId) }, auth),
    saveSphereGetLinkFetchSettings: (auth) => call(SaveSphereLinkFetchSettings, { method: 'GET', path: HUB_SAVESPHERE_LINK_FETCH_SETTINGS_PATH }, auth),
    saveSphereUpdateLinkFetchSettings: (auth, body) => call(SaveSphereLinkFetchSettings, { method: 'PUT', path: HUB_SAVESPHERE_LINK_FETCH_SETTINGS_PATH, body }, auth),
    saveSphereInboxList: (auth, options) => call(SaveSphereInboxListResponse, { method: 'GET', path: `${HUB_SAVESPHERE_INBOX_PATHS.list}${queryOf({ ...options })}` }, auth),
    saveSphereInboxCount: (auth) => call(SaveSphereInboxCount, { method: 'GET', path: HUB_SAVESPHERE_INBOX_PATHS.count }, auth),
    saveSphereInboxTriageItem: (auth, itemId, body) => call(SaveSphereInboxTriageResponse, { method: 'POST', path: saveSphereInboxItemTriagePath(itemId), body }, auth),
    saveSphereInboxTriage: (auth, body) => call(SaveSphereInboxBulkResponse, { method: 'POST', path: HUB_SAVESPHERE_INBOX_PATHS.triage, body }, auth),
    saveSphereInboxSnooze: (auth, body) => call(SaveSphereInboxBulkResponse, { method: 'POST', path: HUB_SAVESPHERE_INBOX_PATHS.snooze, body }, auth),
    saveSphereArchiveBookmark: (auth, itemId) => call(SaveSphereBookmarkArchiveResponse, { method: 'POST', path: saveSphereBookmarkArchivePath(itemId) }, auth),
    saveSphereGetArchiveSettings: (auth) => call(SaveSphereArchiveSettings, { method: 'GET', path: HUB_SAVESPHERE_ARCHIVE_SETTINGS_PATH }, auth),
    saveSphereUpdateArchiveSettings: (auth, body) => call(SaveSphereArchiveSettings, { method: 'PUT', path: HUB_SAVESPHERE_ARCHIVE_SETTINGS_PATH, body }, auth),
    ingestMail: (token, raw, meta) => call(MailIngestResponse, {
      method: 'POST', path: HUB_INGEST_MAIL_PATH, rawBody: raw,
      headers: {
        'content-type': MAIL_INGEST_CONTENT_TYPE, [MAIL_INGEST_HEADERS.rawSize]: String(raw.byteLength), [MAIL_INGEST_HEADERS.cfAuth]: meta.cfAuth,
        ...(meta.envelopeFrom === undefined ? {} : { [MAIL_INGEST_HEADERS.envelopeFrom]: meta.envelopeFrom }),
        ...(meta.envelopeTo === undefined ? {} : { [MAIL_INGEST_HEADERS.envelopeTo]: meta.envelopeTo }),
      },
    }, token),
    saveSphereGetMailAllowlist: (auth) => call(MailAllowlistResponse, { method: 'GET', path: HUB_SAVESPHERE_MAIL_ALLOWLIST_PATH }, auth),
    saveSphereSetMailAllowlist: (auth, entries) => call(MailAllowlistResponse, { method: 'PUT', path: HUB_SAVESPHERE_MAIL_ALLOWLIST_PATH, body: { entries } }, auth),
    saveSphereGetMailSettings: (auth) => call(MailSettingsResponse, { method: 'GET', path: HUB_SAVESPHERE_MAIL_SETTINGS_PATH }, auth),
    saveSphereDeployMailWorker: (auth, body) => call(MailWorkerDeployResponse, { method: 'POST', path: HUB_SAVESPHERE_MAIL_WORKER_DEPLOY_PATH, body }, auth),
    saveSphereListMailConnections: (auth) => call(MailConnectionsResponse, { method: 'GET', path: HUB_SAVESPHERE_MAIL_CONNECTIONS_PATH }, auth),
    saveSphereStartGmailConsent: (auth, body) => call(GmailConsentStart, { method: 'POST', path: HUB_SAVESPHERE_GMAIL_CONSENT_PATH, body: body ?? {} }, auth),
    saveSphereGmailConsentStatus: (auth, pendingId) => call(GmailConsentStatus, { method: 'GET', path: saveSphereGmailConsentStatusPath(pendingId) }, auth),
    saveSphereSetMailConnectionLabel: (auth, id, labelName) => call(MailConnection, { method: 'POST', path: `${saveSphereMailConnectionPath(id)}/label`, body: { labelName } }, auth),
    saveSphereSetMailConnectionEnabled: (auth, id, enabled) => call(MailConnection, { method: 'POST', path: `${saveSphereMailConnectionPath(id)}/enabled`, body: { enabled } }, auth),
    saveSpherePollMailConnection: (auth, id) => call(MailConnectionPollResponse, { method: 'POST', path: `${saveSphereMailConnectionPath(id)}/poll` }, auth),
    saveSphereRemoveMailConnection: (auth, id) => call(MailConnectionRemoveResponse, { method: 'DELETE', path: saveSphereMailConnectionPath(id) }, auth),
    saveSphereListGraphConnections: (auth) => call(GraphConnectionsResponse, { method: 'GET', path: HUB_SAVESPHERE_GRAPH_CONNECTIONS_PATH }, auth),
    saveSphereStartGraphConsent: (auth, body) => call(GraphConsentStart, { method: 'POST', path: HUB_SAVESPHERE_GRAPH_CONSENT_PATH, body }, auth),
    saveSphereGraphConsentStatus: (auth, pendingId) => call(GraphConsentStatus, { method: 'GET', path: saveSphereGraphConsentStatusPath(pendingId) }, auth),
    saveSphereListGraphFolders: (auth, id) => call(GraphFoldersResponse, { method: 'GET', path: `${saveSphereGraphConnectionPath(id)}/folders` }, auth),
    saveSphereSetGraphWatch: (auth, id, body) => call(GraphConnection, { method: 'POST', path: `${saveSphereGraphConnectionPath(id)}/watch`, body }, auth),
    saveSphereSetGraphTeams: (auth, id, body) => call(GraphConnection, { method: 'POST', path: `${saveSphereGraphConnectionPath(id)}/teams`, body }, auth),
    saveSphereSetGraphEnabled: (auth, id, enabled) => call(GraphConnection, { method: 'POST', path: `${saveSphereGraphConnectionPath(id)}/enabled`, body: { enabled } }, auth),
    saveSpherePollGraphConnection: (auth, id) => call(GraphConnectionPollResponse, { method: 'POST', path: `${saveSphereGraphConnectionPath(id)}/poll` }, auth),
    saveSphereRemoveGraphConnection: (auth, id) => call(GraphConnectionRemoveResponse, { method: 'DELETE', path: saveSphereGraphConnectionPath(id) }, auth),
    saveSphereListImapConnections: (auth) => call(ImapConnectionsResponse, { method: 'GET', path: HUB_SAVESPHERE_IMAP_CONNECTIONS_PATH }, auth),
    saveSphereCreateImapConnection: (auth, body) => call(ImapConnection, { method: 'POST', path: HUB_SAVESPHERE_IMAP_CONNECTIONS_PATH, body }, auth),
    saveSphereListImapFolders: (auth, id) => call(ImapFoldersResponse, { method: 'GET', path: `${saveSphereImapConnectionPath(id)}/folders` }, auth),
    saveSphereSetImapFolder: (auth, id, body) => call(ImapConnection, { method: 'POST', path: `${saveSphereImapConnectionPath(id)}/folder`, body }, auth),
    saveSphereSetImapEnabled: (auth, id, enabled) => call(ImapConnection, { method: 'POST', path: `${saveSphereImapConnectionPath(id)}/enabled`, body: { enabled } }, auth),
    saveSpherePollImapConnection: (auth, id) => call(ImapConnectionPollResponse, { method: 'POST', path: `${saveSphereImapConnectionPath(id)}/poll` }, auth),
    saveSphereRemoveImapConnection: (auth, id) => call(ImapConnectionRemoveResponse, { method: 'DELETE', path: saveSphereImapConnectionPath(id) }, auth),
    saveSphereTrashSummary: (auth) => call(SaveSphereTrashSummary, { method: 'GET', path: HUB_SAVESPHERE_TRASH_PATH }, auth),
    saveSpherePurgePreview: (auth, body) => call(SaveSpherePurgePreview, { method: 'POST', path: HUB_SAVESPHERE_PURGE_PREVIEW_PATH, body: body ?? {} }, auth),
    saveSpherePurge: (auth, body) => call(SaveSpherePurgeResponse, { method: 'POST', path: HUB_SAVESPHERE_PURGE_PATH, body }, auth),
    saveSphereListTypes: (auth, options) => call(SaveSphereTypesResponse, { method: 'GET', path: `${HUB_SAVESPHERE_TYPES_PATH}${queryOf({ includeDeleted: options?.includeDeleted })}` }, auth),
    saveSphereGetType: (auth, id) => call(SaveSphereTypeDetailResponse, { method: 'GET', path: saveSphereTypePath(id) }, auth),
    saveSphereCreateType: (auth, body) => call(SaveSphereItemTypeEntry, { method: 'POST', path: HUB_SAVESPHERE_TYPES_PATH, body }, auth),
    saveSphereUpdateType: (auth, id, body) => call(SaveSphereItemTypeEntry, { method: 'PATCH', path: saveSphereTypePath(id), body }, auth),
    saveSphereDeleteType: (auth, id) => call(SaveSphereItemTypeEntry, { method: 'DELETE', path: saveSphereTypePath(id) }, auth),
    saveSphereReorderTypes: (auth, body) => call(SaveSphereTypesResponse, { method: 'POST', path: HUB_SAVESPHERE_TYPES_REORDER_PATH, body }, auth),
    saveSphereTypeMovePreview: (auth, id, body) => call(SaveSphereTypeMovePreview, { method: 'POST', path: saveSphereTypeMoveItemsPreviewPath(id), body }, auth),
    saveSphereTypeMove: (auth, id, body) => call(SaveSphereTypeMoveResponse, { method: 'POST', path: saveSphereTypeMoveItemsPath(id), body }, auth),
    saveSphereListProperties: (auth, typeId, options) => call(SaveSpherePropertiesResponse, { method: 'GET', path: `${HUB_SAVESPHERE_PROPERTIES_PATH}${queryOf({ typeId, includeDeleted: options?.includeDeleted })}` }, auth),
    saveSphereCreateProperty: (auth, body) => call(SaveSpherePropertyDef, { method: 'POST', path: HUB_SAVESPHERE_PROPERTIES_PATH, body }, auth),
    saveSphereUpdateProperty: (auth, id, body) => call(SaveSpherePropertyDef, { method: 'PATCH', path: saveSpherePropertyPath(id), body }, auth),
    saveSphereDeleteProperty: (auth, id) => call(SaveSpherePropertyDeleteResponse, { method: 'DELETE', path: saveSpherePropertyPath(id) }, auth),
    saveSphereReorderProperties: (auth, body) => call(SaveSpherePropertiesResponse, { method: 'POST', path: HUB_SAVESPHERE_PROPERTIES_REORDER_PATH, body }, auth),
    saveSpherePropertyKindChangePreview: (auth, id, body) => call(SaveSpherePropertyKindChangePreview, { method: 'POST', path: saveSpherePropertyKindChangePreviewPath(id), body }, auth),
    saveSpherePropertyKindChange: (auth, id, body) => call(SaveSpherePropertyKindChangeResponse, { method: 'POST', path: saveSpherePropertyKindChangePath(id), body }, auth),
    saveSpherePropertyBulkSetPreview: (auth, id, body) => call(SaveSpherePropertyBulkSetPreview, { method: 'POST', path: saveSpherePropertyBulkSetPreviewPath(id), body }, auth),
    saveSphereItemComputed: (auth, itemId) => call(SaveSphereItemComputedResponse, { method: 'GET', path: saveSphereItemComputedPath(itemId) }, auth),
    saveSphereMarkItemOpened: (auth, itemId) => call(SaveSphereItemOpenedResponse, { method: 'POST', path: saveSphereItemOpenedPath(itemId) }, auth),
    saveSphereGetItemProperties: (auth, itemId) => call(SaveSphereItemPropertiesResponse, { method: 'GET', path: saveSphereItemPropertiesPath(itemId) }, auth),
    saveSphereUpdateItemProperties: (auth, itemId, body) => call(SaveSphereItemPropertiesWriteResponse, { method: 'PATCH', path: saveSphereItemPropertiesPath(itemId), body }, auth),
    saveSphereSetItemProperty: (auth, itemId, propertyId, body) => call(SaveSphereItemPropertiesWriteResponse, { method: 'PUT', path: saveSphereItemPropertyPath(itemId, propertyId), body }, auth),
    saveSphereListViews: (auth, options) => call(SaveSphereViewsResponse, { method: 'GET', path: `${HUB_SAVESPHERE_VIEWS_PATH}${queryOf({ includeDeleted: options?.includeDeleted })}` }, auth),
    saveSphereGetView: (auth, id) => call(SaveSphereView, { method: 'GET', path: saveSphereViewPath(id) }, auth),
    saveSphereCreateView: (auth, body) => call(SaveSphereView, { method: 'POST', path: HUB_SAVESPHERE_VIEWS_PATH, body }, auth),
    saveSphereUpdateView: (auth, id, body) => call(SaveSphereView, { method: 'PATCH', path: saveSphereViewPath(id), body }, auth),
    saveSphereDeleteView: (auth, id) => call(SaveSphereView, { method: 'DELETE', path: saveSphereViewPath(id) }, auth),
    saveSphereReorderViews: (auth, body) => call(SaveSphereViewsResponse, { method: 'POST', path: HUB_SAVESPHERE_VIEWS_REORDER_PATH, body }, auth),
    saveSphereEvaluateView: (auth, id, body) => call(SaveSphereQueryResult, { method: 'POST', path: saveSphereViewEvaluatePath(id), body: body ?? {} }, auth),
    saveSphereEvaluateQuery: (auth, body) => call(SaveSphereQueryResult, { method: 'POST', path: HUB_SAVESPHERE_QUERY_EVALUATE_PATH, body }, auth),
    saveSphereListSavedSearches: (auth, options) => call(SaveSphereSavedSearchesResponse, { method: 'GET', path: `${HUB_SAVESPHERE_SAVED_SEARCHES_PATH}${queryOf({ includeDeleted: options?.includeDeleted })}` }, auth),
    saveSphereGetSavedSearch: (auth, id) => call(SaveSphereSavedSearch, { method: 'GET', path: saveSphereSavedSearchPath(id) }, auth),
    saveSphereCreateSavedSearch: (auth, body) => call(SaveSphereSavedSearch, { method: 'POST', path: HUB_SAVESPHERE_SAVED_SEARCHES_PATH, body }, auth),
    saveSphereUpdateSavedSearch: (auth, id, body) => call(SaveSphereSavedSearch, { method: 'PATCH', path: saveSphereSavedSearchPath(id), body }, auth),
    saveSphereDeleteSavedSearch: (auth, id) => call(SaveSphereSavedSearch, { method: 'DELETE', path: saveSphereSavedSearchPath(id) }, auth),
    saveSphereReorderSavedSearches: (auth, body) => call(SaveSphereSavedSearchesResponse, { method: 'POST', path: HUB_SAVESPHERE_SAVED_SEARCHES_REORDER_PATH, body }, auth),
    saveSphereEvaluateSavedSearch: (auth, id, body) => call(SaveSphereQueryResult, { method: 'POST', path: saveSphereSavedSearchEvaluatePath(id), body: body ?? {} }, auth),
    saveSphereMakeSmartCollection: (auth, savedSearchId, body) => call(SaveSphereSmartCollection, { method: 'POST', path: saveSphereSavedSearchSmartCollectionPath(savedSearchId), body: body ?? {} }, auth),
    saveSphereSmartCollectionMembers: (auth, collectionId, options) => call(SaveSphereQueryResult, { method: 'GET', path: `${saveSphereCollectionMembersPath(collectionId)}${queryOf({ cursor: options?.cursor, pageSize: options?.pageSize })}` }, auth),
    saveSphereFreezeCollectionPreview: (auth, collectionId) => call(SaveSphereSmartCollectionFreezePreview, { method: 'POST', path: saveSphereCollectionFreezePreviewPath(collectionId), body: {} }, auth),
    saveSphereFreezeCollection: (auth, collectionId, body) => call(SaveSphereSmartCollectionFreezeResponse, { method: 'POST', path: saveSphereCollectionFreezeConfirmPath(collectionId), body }, auth),
    saveSphereUndoFreezeCollection: (auth, collectionId, body) => call(SaveSphereSmartCollectionFreezeUndoResponse, { method: 'POST', path: saveSphereCollectionFreezeUndoPath(collectionId), body }, auth),
    saveSphereCompleteTask: (auth, taskId, body) => call(SaveSphereTaskCompleteResponse, { method: 'POST', path: saveSphereTaskCompletePath(taskId), body: body ?? {} }, auth),
    saveSphereUndoTaskCompletion: (auth, taskId, body) => call(SaveSphereTaskCompleteUndoResponse, { method: 'POST', path: saveSphereTaskCompleteUndoPath(taskId), body }, auth),
    saveSphereListTaskCompletions: (auth, taskId, options) => call(SaveSphereTaskCompletionsResponse, { method: 'GET', path: `${saveSphereTaskCompletionsPath(taskId)}${queryOf({ limit: options?.limit, cursor: options?.cursor })}` }, auth),
    saveSphereTasksSummary: (auth) => call(SaveSphereTasksSummary, { method: 'GET', path: HUB_SAVESPHERE_TASKS_SUMMARY_PATH }, auth),
    saveSphereSkipTask: (auth, taskId, body) => call(SaveSphereTaskSkipResponse, { method: 'POST', path: saveSphereTaskSkipPath(taskId), body: body ?? {} }, auth),
    saveSphereUndoTaskSkip: (auth, taskId, body) => call(SaveSphereTaskSkipUndoResponse, { method: 'POST', path: saveSphereTaskSkipUndoPath(taskId), body }, auth),
    saveSphereListReminders: (auth, query) => call(SaveSphereRemindersResponse, { method: 'GET', path: `${HUB_SAVESPHERE_REMINDERS_PATH}${queryOf({ itemId: query?.itemId, state: query?.state, from: query?.from, to: query?.to, limit: query?.limit, cursor: query?.cursor })}` }, auth),
    saveSphereCreateReminder: (auth, body) => call(SaveSphereReminder, { method: 'POST', path: HUB_SAVESPHERE_REMINDERS_PATH, body }, auth),
    saveSphereUpdateReminder: (auth, reminderId, body) => call(SaveSphereReminder, { method: 'PATCH', path: saveSphereReminderPath(reminderId), body }, auth),
    saveSphereDeleteReminder: (auth, reminderId) => call(SaveSphereReminderDeleteResponse, { method: 'DELETE', path: saveSphereReminderPath(reminderId) }, auth),
    saveSphereRescheduleReminders: (auth, body) => call(SaveSphereRemindersRescheduleResponse, { method: 'POST', path: HUB_SAVESPHERE_REMINDERS_RESCHEDULE_PATH, body }, auth),
    saveSphereReminderSettings: (auth) => call(SaveSphereReminderSettings, { method: 'GET', path: HUB_SAVESPHERE_REMINDERS_SETTINGS_PATH }, auth),
    saveSphereUpdateReminderSettings: (auth, body) => call(SaveSphereReminderSettings, { method: 'PUT', path: HUB_SAVESPHERE_REMINDERS_SETTINGS_PATH, body }, auth),
    saveSphereCardsMakePreview: (auth, body) => call(SaveSphereCardsMakePreview, { method: 'POST', path: HUB_SAVESPHERE_CARDS_MAKE_PREVIEW_PATH, body }, auth),
    saveSphereCardsMakeConfirm: (auth, body) => call(SaveSphereCardsMakeResponse, { method: 'POST', path: HUB_SAVESPHERE_CARDS_MAKE_CONFIRM_PATH, body }, auth),
    saveSphereListDecks: (auth) => call(SaveSphereDecksResponse, { method: 'GET', path: HUB_SAVESPHERE_DECKS_PATH }, auth),
    saveSphereDeckQueue: (auth, deckId, query) => call(SaveSphereQueueResponse, { method: 'GET', path: `${saveSphereDeckQueuePath(deckId)}${queryOf({ limit: query?.limit })}` }, auth),
    saveSphereRateCard: (auth, itemId, ordinal, body) => call(SaveSphereCardReviewResponse, { method: 'POST', path: `${saveSphereCardPath(itemId, ordinal)}/review`, body }, auth),
    saveSphereUndoCardReview: (auth, itemId, ordinal, body) => call(SaveSphereCardReviewResponse, { method: 'POST', path: `${saveSphereCardPath(itemId, ordinal)}/review/undo`, body }, auth),
    saveSphereCardsResetPreview: (auth, body) => call(SaveSphereCardsResetPreview, { method: 'POST', path: HUB_SAVESPHERE_CARDS_RESET_PREVIEW_PATH, body }, auth),
    saveSphereCardsResetConfirm: (auth, body) => call(SaveSphereCardsResetResponse, { method: 'POST', path: HUB_SAVESPHERE_CARDS_RESET_CONFIRM_PATH, body }, auth),
    saveSphereUndoCardsReset: (auth, body) => call(SaveSphereCardsResetUndoResponse, { method: 'POST', path: HUB_SAVESPHERE_CARDS_RESET_UNDO_PATH, body }, auth),
    saveSphereAiSettings: (auth) => call(SaveSphereAiSettings, { method: 'GET', path: HUB_SAVESPHERE_AI_SETTINGS_PATH }, auth),
    saveSphereAiUpdateSettings: (auth, body) => call(SaveSphereAiSettings, { method: 'PUT', path: HUB_SAVESPHERE_AI_SETTINGS_PATH, body }, auth),
    saveSphereAiAddProvider: (auth, body) => call(SaveSphereAiProviderAddResponse, { method: 'POST', path: HUB_SAVESPHERE_AI_PROVIDERS_PATH, body }, auth),
    saveSphereAiRemoveProvider: (auth, providerId) => call(SaveSphereAiProviderRemoveResponse, { method: 'DELETE', path: saveSphereAiProviderPath(providerId) }, auth),
    saveSphereAiSetProviderModels: (auth, providerId, body) => call(SaveSphereAiProvider, { method: 'PUT', path: saveSphereAiProviderModelsPath(providerId), body }, auth),
    saveSphereAiSetKey: (auth, providerId, body) => call(SaveSphereAiKeyResponse, { method: 'PUT', path: saveSphereAiProviderKeyPath(providerId), body }, auth),
    saveSphereAiClearKey: (auth, providerId) => call(SaveSphereAiKeyResponse, { method: 'DELETE', path: saveSphereAiProviderKeyPath(providerId) }, auth),
    saveSphereAiSetCap: (auth, body) => call(SaveSphereAiCapResponse, { method: 'PUT', path: HUB_SAVESPHERE_AI_CAP_PATH, body }, auth),
    saveSphereAiProposals: (auth, query) => call(SaveSphereProposalsResponse, { method: 'GET', path: `${HUB_SAVESPHERE_AI_PROPOSALS_PATH}${queryOf({ itemId: query?.itemId, status: query?.status, limit: query?.limit })}` }, auth),
    saveSphereItemProposal: (auth, itemId) => call(SaveSphereItemProposalResponse, { method: 'GET', path: saveSphereItemProposalPath(itemId) }, auth),
    saveSphereAcceptProposal: (auth, proposalId, body) => call(SaveSphereAcceptProposalResponse, { method: 'POST', path: saveSphereAiProposalAcceptPath(proposalId), body: body ?? {} }, auth),
    saveSphereRejectProposal: (auth, proposalId, body) => call(SaveSphereRejectProposalResponse, { method: 'POST', path: saveSphereAiProposalRejectPath(proposalId), body: body ?? {} }, auth),
    saveSphereUndoProposal: (auth, proposalId) => call(SaveSphereUndoProposalResponse, { method: 'POST', path: saveSphereAiProposalUndoPath(proposalId), body: {} }, auth),
    saveSphereSetItemPins: (auth, itemId, body) => call(SaveSpherePinsResponse, { method: 'PUT', path: saveSphereItemPinsPath(itemId), body }, auth),
    saveSphereRemoveItemPin: (auth, itemId, field) => call(SaveSpherePinsResponse, { method: 'DELETE', path: saveSphereItemPinPath(itemId, field) }, auth),
    saveSphereOrganizeItem: (auth, itemId) => call(SaveSphereOrganizeRequestResponse, { method: 'POST', path: saveSphereItemOrganizePath(itemId), body: {} }, auth),
    saveSphereItemNearDuplicates: (auth, itemId) => call(SaveSphereNearDuplicatesResponse, { method: 'GET', path: saveSphereItemNearDuplicatesPath(itemId) }, auth),
    saveSphereCopilotAsk: (auth, body) => call(SaveSphereCopilotAskResponse, { method: 'POST', path: HUB_SAVESPHERE_COPILOT_ASK_PATH, body }, auth),
    saveSphereCopilotPreview: (auth, body) => call(SaveSphereCopilotPreviewResponse, { method: 'POST', path: HUB_SAVESPHERE_COPILOT_PREVIEW_PATH, body }, auth),
    saveSphereCopilotThreads: (auth) => call(SaveSphereCopilotThreadsResponse, { method: 'GET', path: HUB_SAVESPHERE_COPILOT_THREADS_PATH }, auth),
    saveSphereCopilotThread: (auth, threadId) => call(SaveSphereCopilotThread, { method: 'GET', path: saveSphereCopilotThreadPath(threadId) }, auth),
    saveSphereCopilotDeleteThread: (auth, threadId) => call(SaveSphereCopilotDeleteResponse, { method: 'DELETE', path: saveSphereCopilotThreadPath(threadId) }, auth),
    saveSphereCopilotDeleteAllThreads: (auth, confirm) => call(SaveSphereCopilotDeleteResponse, { method: 'DELETE', path: HUB_SAVESPHERE_COPILOT_THREADS_PATH, body: { confirm } }, auth),
    saveSphereSummarize: (auth, target) => call(SaveSphereSummarizeResponse, { method: 'POST', path: HUB_SAVESPHERE_SUMMARIES_PATH, body: { target } }, auth),
    saveSphereSummaryPreview: (auth, target) => call(SaveSphereSummaryPreviewResponse, { method: 'POST', path: HUB_SAVESPHERE_SUMMARIES_PREVIEW_PATH, body: { target } }, auth),
    saveSphereGetSummary: (auth, target) => call(SaveSphereSummaryGetResponse, { method: 'GET', path: `${HUB_SAVESPHERE_SUMMARIES_PATH}${queryOf({ targetKind: target.kind, targetId: target.id })}` }, auth),
    saveSphereDeleteSummary: (auth, summaryId) => call(SaveSphereSummaryDeleteResponse, { method: 'DELETE', path: saveSphereSummaryPath(summaryId) }, auth),
    saveSphereItemRelated: (auth, itemId) => call(SaveSphereRelatedResponse, { method: 'GET', path: saveSphereItemRelatedPath(itemId) }, auth),
    saveSphereResurface: (auth, query) => call(SaveSphereResurfaceResponse, { method: 'GET', path: `${HUB_SAVESPHERE_RESURFACE_PATH}${queryOf({ mode: query?.mode })}` }, auth),
    saveSphereResurfaceSettings: (auth) => call(SaveSphereResurfaceSettings, { method: 'GET', path: HUB_SAVESPHERE_RESURFACE_SETTINGS_PATH }, auth),
    saveSphereUpdateResurfaceSettings: (auth, body) => call(SaveSphereResurfaceSettings, { method: 'PUT', path: HUB_SAVESPHERE_RESURFACE_SETTINGS_PATH, body }, auth),
    saveSphereItemResurface: (auth, itemId, body) => call(SaveSphereResurfaceActionResponse, { method: 'POST', path: saveSphereItemResurfacePath(itemId), body }, auth),
    saveSphereClearItemResurface: (auth, itemId) => call(SaveSphereResurfaceActionResponse, { method: 'DELETE', path: saveSphereItemResurfacePath(itemId) }, auth),
    saveSphereNotifyPreferences: (auth) => call(SaveSphereNotifyPreferences, { method: 'GET', path: HUB_SAVESPHERE_NOTIFY_PREFERENCES_PATH }, auth),
    saveSphereUpdateNotifyPreferences: (auth, body) => call(SaveSphereNotifyPreferences, { method: 'PUT', path: HUB_SAVESPHERE_NOTIFY_PREFERENCES_PATH, body }, auth),
    saveSphereNotifyTest: (auth, body) => call(SaveSphereNotifyTestResponse, { method: 'POST', path: HUB_SAVESPHERE_NOTIFY_TEST_PATH, body }, auth),
    saveSphereNotifyClientEvent: (auth, body) => call(SaveSphereNotifyClientEventResponse, { method: 'POST', path: HUB_SAVESPHERE_NOTIFY_EVENTS_PATH, body }, auth),
    saveSphereNotifyDigest: (auth) => call(SaveSphereDigestState, { method: 'GET', path: HUB_SAVESPHERE_NOTIFY_DIGEST_PATH }, auth),
    saveSphereUpdateNotifyDigest: (auth, body) => call(SaveSphereDigestState, { method: 'PUT', path: HUB_SAVESPHERE_NOTIFY_DIGEST_PATH, body }, auth),
    saveSphereNotifyDigestTest: (auth) => call(SaveSphereDigestTestResponse, { method: 'POST', path: HUB_SAVESPHERE_NOTIFY_DIGEST_TEST_PATH, body: {} }, auth),
    saveSphereNotifyDigestConsent: (auth, body) => call(SaveSphereDigestConsentStart, { method: 'POST', path: HUB_SAVESPHERE_NOTIFY_DIGEST_CONSENT_PATH, body }, auth),
    saveSphereNotifyDigestRevoke: (auth, body) => call(SaveSphereDigestRevokeResponse, { method: 'POST', path: HUB_SAVESPHERE_NOTIFY_DIGEST_REVOKE_PATH, body }, auth),
    saveSphereAiLedger: (auth, query) => call(SaveSphereAiLedgerResponse, { method: 'GET', path: `${HUB_SAVESPHERE_AI_LEDGER_PATH}${queryOf({ month: query?.month, limit: query?.limit })}` }, auth),
    saveSphereAiUsage: (auth) => call(SaveSphereAiUsageResponse, { method: 'GET', path: HUB_SAVESPHERE_AI_USAGE_PATH }, auth),
    saveSphereAiDisclosure: (auth) => call(SaveSphereAiDisclosureResponse, { method: 'GET', path: HUB_SAVESPHERE_AI_DISCLOSURE_PATH }, auth),
    saveSphereAiProcessing: (auth) => call(SaveSphereAiProcessingStatus, { method: 'GET', path: HUB_SAVESPHERE_AI_PROCESSING_PATH }, auth),
    saveSphereAiPause: (auth) => call(SaveSphereAiPauseResponse, { method: 'POST', path: HUB_SAVESPHERE_AI_PROCESSING_PAUSE_PATH }, auth),
    saveSphereAiResume: (auth) => call(SaveSphereAiPauseResponse, { method: 'POST', path: HUB_SAVESPHERE_AI_PROCESSING_RESUME_PATH }, auth),
    saveSphereAiCancelQueued: (auth, body) => call(SaveSphereAiCancelResponse, { method: 'POST', path: HUB_SAVESPHERE_AI_PROCESSING_CANCEL_PATH, body }, auth),
    saveSphereItemDerived: (auth, itemId) => call(SaveSphereItemDerivedResponse, { method: 'GET', path: saveSphereItemDerivedPath(itemId) }, auth),
    saveSphereAiEmbeddings: (auth) => call(SaveSphereEmbeddingsStatus, { method: 'GET', path: HUB_SAVESPHERE_AI_EMBEDDINGS_PATH }, auth),
    saveSphereAiEmbeddingsDriftCheck: (auth, body) => call(SaveSphereEmbeddingsDriftReport, { method: 'POST', path: HUB_SAVESPHERE_AI_EMBEDDINGS_DRIFT_PATH, body: body ?? {} }, auth),
    saveSphereAiEmbeddingsRebuildPreview: (auth) => call(SaveSphereEmbeddingsRebuildPreview, { method: 'POST', path: HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PREVIEW_PATH }, auth),
    saveSphereAiEmbeddingsRebuild: (auth, body) => call(SaveSphereEmbeddingsRebuildResponse, { method: 'POST', path: HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PATH, body }, auth),
    saveSphereAiEmbeddingModel: (auth) => call(SaveSphereEmbeddingModelStatus, { method: 'GET', path: HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_PATH }, auth),
    saveSphereAiEmbeddingModelInstall: (auth) => call(SaveSphereEmbeddingModelStatus, { method: 'POST', path: HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_INSTALL_PATH }, auth),
    saveSphereAiTranscription: (auth) => call(SaveSphereTranscriptionStatus, { method: 'GET', path: HUB_SAVESPHERE_AI_TRANSCRIPTION_PATH }, auth),
    saveSphereAiTranscriptionModelInstall: (auth, body) => call(SaveSphereTranscriptionStatus, { method: 'POST', path: HUB_SAVESPHERE_AI_TRANSCRIPTION_MODEL_INSTALL_PATH, body }, auth),
    saveSphereAiTranscriptionSettings: (auth, body) => call(SaveSphereTranscriptionStatus, { method: 'PUT', path: HUB_SAVESPHERE_AI_TRANSCRIPTION_SETTINGS_PATH, body }, auth),
    saveSphereItemTranscripts: (auth, itemId) => call(SaveSphereItemTranscripts, { method: 'GET', path: saveSphereItemTranscriptPath(itemId) }, auth),
    saveSphereRecognizeCloud: (auth, itemId, body) => call(SaveSphereRecognizeCloudResponse, { method: 'POST', path: saveSphereItemRecognizeCloudPath(itemId), body: body ?? {} }, auth),
    saveSphereSetItemNeverCloud: (auth, itemId, value) => call(SaveSphereNeverCloudResponse, { method: 'PUT', path: saveSphereItemNeverCloudPath(itemId), body: { value } satisfies SaveSphereNeverCloudRequest }, auth),
    saveSphereTranscribeItem: (auth, itemId, body) => call(SaveSphereTranscribeResponse, { method: 'POST', path: saveSphereItemTranscribePath(itemId), body: body ?? {} }, auth),
    saveSphereCardsSettings: (auth) => call(SaveSphereSrsSettings, { method: 'GET', path: HUB_SAVESPHERE_CARDS_SETTINGS_PATH }, auth),
    saveSphereUpdateCardsSettings: (auth, body) => call(SaveSphereSrsSettings, { method: 'PUT', path: HUB_SAVESPHERE_CARDS_SETTINGS_PATH, body }, auth),
    saveSphereExportDeck: async (auth, options) => {
      const res = await transport.request(authorized({ method: 'GET', path: `${HUB_SAVESPHERE_DECKS_EXPORT_PATH}${queryOf({ format: options.format, deckId: options.deckId })}`, responseType: 'bytes' }, auth));
      if (res.status < 200 || res.status >= 300) {
        if (Value.Check(SaveSphereErrorEnvelope, res.body)) throw new HubApiError(res.status, res.body.error.code, res.body.error.message, res.body.error.reason);
        throw new HubProtocolError(`Hub returned HTTP ${res.status} without a valid error envelope`, res.status);
      }
      if (!(res.body instanceof Uint8Array)) throw new HubProtocolError('The transport did not return the deck export as bytes', res.status);
      const named = /filename="([^"\\/\r\n]{1,200})"/.exec(headerOf(res.headers, 'content-disposition') ?? '')?.[1];
      return { bytes: res.body, fileName: named ?? `dude-deck.${options.format === 'markdown' ? 'md' : options.format}`, mediaType: headerOf(res.headers, 'content-type') ?? 'application/octet-stream' };
    },
    saveSphereOpenJournalEntry: (auth, body) => call(SaveSphereJournalOpenResponse, { method: 'POST', path: HUB_SAVESPHERE_JOURNAL_OPEN_PATH, body }, auth),
    saveSphereListJournalEntries: (auth, range) => call(SaveSphereJournalEntriesResponse, { method: 'GET', path: `${HUB_SAVESPHERE_JOURNAL_ENTRIES_PATH}${queryOf({ from: range.from, to: range.to })}` }, auth),
    saveSphereJournalOnThisDay: (auth, today, options) => call(SaveSphereJournalOnThisDayResponse, { method: 'GET', path: `${HUB_SAVESPHERE_JOURNAL_ON_THIS_DAY_PATH}${queryOf({ today, maxYears: options?.maxYears })}` }, auth),
    saveSphereGraphLocal: (auth, itemId, options) => call(SaveSphereGraphResponse, { method: 'GET', path: `${HUB_SAVESPHERE_GRAPH_LOCAL_PATH}/${seg(itemId)}${queryOf({ depth: options?.depth })}` }, auth),
    saveSphereGraphGlobal: (auth, query) => call(SaveSphereGraphResponse, {
      method: 'GET',
      path: `${HUB_SAVESPHERE_GRAPH_GLOBAL_PATH}${queryOf({
        types: query?.types?.join(','), tags: query?.tags?.join(','), collections: query?.collectionIds?.join(','), from: query?.from, to: query?.to, q: query?.q,
        orphans: query?.showOrphans === undefined ? undefined : query.showOrphans, expand: query?.expand?.join(','),
      })}`,
    }, auth),
    saveSphereRecognitionStatus: (auth) => call(SaveSphereRecognitionStatus, { method: 'GET', path: HUB_SAVESPHERE_RECOGNITION_PATH }, auth),
    saveSphereUpdateRecognitionSettings: (auth, body) => call(SaveSphereRecognitionSettings, { method: 'PUT', path: HUB_SAVESPHERE_RECOGNITION_SETTINGS_PATH, body }, auth),
    saveSphereRecognitionRerunPreview: (auth) => call(SaveSphereRecognitionRerunPreview, { method: 'POST', path: HUB_SAVESPHERE_RECOGNITION_RERUN_PREVIEW_PATH, body: {} }, auth),
    saveSphereRecognitionRerun: (auth, body) => call(SaveSphereRecognitionRerunResponse, { method: 'POST', path: HUB_SAVESPHERE_RECOGNITION_RERUN_PATH, body }, auth),
    saveSphereGetBlob: (auth, sha256, options) => getBlob(saveSphereBlobPath, auth, sha256, options),
    saveSphereExportPreview: (auth, body) => call(SaveSphereExportPreview, { method: 'POST', path: HUB_SAVESPHERE_EXPORT_PATHS.preview, body: body ?? {} }, auth),
    saveSphereExportStart: (auth, body) => call(SaveSphereExportJob, { method: 'POST', path: HUB_SAVESPHERE_EXPORT_PATHS.create, body }, auth),
    saveSphereExportJobs: (auth) => call(SaveSphereExportJobsResponse, { method: 'GET', path: HUB_SAVESPHERE_EXPORT_PATHS.jobs }, auth),
    saveSphereExportJob: (auth, id) => call(SaveSphereExportJob, { method: 'GET', path: saveSphereExportJobPath(id) }, auth),
    saveSphereExportDelete: (auth, id) => call(SaveSphereExportDeleteResponse, { method: 'DELETE', path: saveSphereExportJobPath(id) }, auth),
    saveSphereExportDownload: (auth, id, options) => getBlob(saveSphereExportDownloadPath, auth, id, options),
    saveSphereImportPreview: (auth, body) => call(SaveSphereImportPreview, { method: 'POST', path: HUB_SAVESPHERE_IMPORT_PATHS.preview, body }, auth),
    saveSphereImportStart: (auth, body) => call(SaveSphereImportJob, { method: 'POST', path: HUB_SAVESPHERE_IMPORT_PATHS.create, body }, auth),
    saveSphereImportJobs: (auth) => call(SaveSphereImportJobsResponse, { method: 'GET', path: HUB_SAVESPHERE_IMPORT_PATHS.jobs }, auth),
    saveSphereImportJob: (auth, id) => call(SaveSphereImportJob, { method: 'GET', path: saveSphereImportJobPath(id) }, auth),
    saveSphereImportSources: (auth) => call(SaveSphereImportSourcesResponse, { method: 'GET', path: HUB_SAVESPHERE_IMPORTS_PATHS.sources }, auth),
    saveSphereImportStage: (auth, body) => call(SaveSphereImportRun, { method: 'POST', path: HUB_SAVESPHERE_IMPORTS_PATHS.runs, body }, auth),
    saveSphereImportRuns: (auth) => call(SaveSphereImportRunsResponse, { method: 'GET', path: HUB_SAVESPHERE_IMPORTS_PATHS.runs }, auth),
    saveSphereImportRun: (auth, id) => call(SaveSphereImportRun, { method: 'GET', path: saveSphereImportRunPath(id) }, auth),
    saveSphereImportRunPreview: (auth, id) => call(SaveSphereImportRunPreview, { method: 'GET', path: saveSphereImportRunPreviewPath(id) }, auth),
    saveSphereImportRunCommit: (auth, id, digest) => call(SaveSphereImportRun, { method: 'POST', path: saveSphereImportRunCommitPath(id), body: { digest } }, auth),
    saveSphereImportRunCancel: (auth, id) => call(SaveSphereImportRun, { method: 'POST', path: saveSphereImportRunCancelPath(id) }, auth),
    saveSphereImportRunReport: (auth, id) => call(SaveSphereImportReport, { method: 'GET', path: saveSphereImportRunReportPath(id) }, auth),
    saveSphereImportGraphStart: (auth, body) => call(SaveSphereImportRun, { method: 'POST', path: HUB_SAVESPHERE_IMPORTS_GRAPH_PATH, body }, auth),
    saveSphereImportRunFetch: (auth, id, body) => call(SaveSphereImportRun, { method: 'POST', path: saveSphereImportRunFetchPath(id), body }, auth),
    saveSphereReplicaEnable: (auth) => call(SaveSphereReplicaState, { method: 'POST', path: HUB_SAVESPHERE_REPLICA_PATHS.enable, body: {} }, auth),
    saveSphereReplicaPreview: (auth, options) => call(SaveSphereReplicaPreview, { method: 'GET', path: `${HUB_SAVESPHERE_REPLICA_PATHS.preview}${queryOf({ budgetBytes: options?.budgetBytes })}` }, auth),
    saveSphereReplicaConfirm: (auth, body) => call(SaveSphereReplicaState, { method: 'POST', path: HUB_SAVESPHERE_REPLICA_PATHS.confirm, body: body ?? {} }, auth),
    saveSphereReplicaGetBudget: (auth) => call(SaveSphereReplicaBudget, { method: 'GET', path: HUB_SAVESPHERE_REPLICA_PATHS.budgets }, auth),
    saveSphereReplicaSetBudget: (auth, body) => call(SaveSphereReplicaBudget, { method: 'PUT', path: HUB_SAVESPHERE_REPLICA_PATHS.budgets, body }, auth),
    saveSphereReplicaDisable: (auth) => call(SaveSphereReplicaState, { method: 'POST', path: HUB_SAVESPHERE_REPLICA_PATHS.disable, body: {} }, auth),
    saveSphereReplicaReadFeed: (auth, query) => call(SaveSphereReplicaFeedResponse, { method: 'GET', path: `${HUB_SAVESPHERE_REPLICA_PATHS.feed}${queryOf({ afterSeq: query?.afterSeq, limit: query?.limit, feedVersion: query?.feedVersion })}` }, auth),
    saveSphereReplicaReadEntities: (auth, refs) => call(SaveSphereReplicaEntitiesResponse, { method: 'POST', path: HUB_SAVESPHERE_REPLICA_PATHS.entities, body: { refs } }, auth),
    saveSphereReplicaPushOps: (auth, ops) => call(SaveSphereReplicaOpsResponse, { method: 'POST', path: HUB_SAVESPHERE_REPLICA_PATHS.ops, body: { ops } }, auth),
    saveSphereReplicaGetDoc: (auth, id, docId) => call(SaveSphereDocStateResponse, { method: 'GET', path: `${saveSphereReplicaItemDocPath(id)}${queryOf({ docId })}` }, auth),
    saveSphereReplicaPushDocUpdates: (auth, id, updates, docId) => call(SaveSphereDocPushResponse, { method: 'POST', path: `${saveSphereReplicaItemDocUpdatesPath(id)}${queryOf({ docId })}`, body: { updates: updates.map((update) => ({ update })) } }, auth),
    saveSphereReplicaPullDocUpdates: (auth, id, query) => call(SaveSphereDocPullResponse, { method: 'GET', path: `${saveSphereReplicaItemDocUpdatesPath(id)}${queryOf({ docId: query?.docId, afterSeq: query?.afterSeq, limit: query?.limit })}` }, auth),
    saveSphereReplicaGetBlob: (auth, sha256, options) => getBlob(saveSphereReplicaBlobPath, auth, sha256, options),
    saveSphereReplicaEnsureAnnotationLayer: (auth, itemId, attachmentId) => call(SaveSphereAnnotationLayer, { method: 'POST', path: saveSphereReplicaAnnotationLayerPath(itemId, attachmentId) }, auth),
    saveSphereReplicaAddAttachment: (auth, itemId, body) => call(SaveSphereAttachment, { method: 'POST', path: saveSphereReplicaItemAttachmentsPath(itemId), body }, auth),

    saveSphereVaultStatus: (auth) => call(SaveSphereVaultStatus, { method: 'GET', path: HUB_SAVESPHERE_VAULT_PATHS.status }, auth),
    saveSphereVaultCreate: (auth) => call(SaveSphereVaultCreateResponse, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.create, body: {} }, auth),
    saveSphereVaultUnlock: (auth, options) => call(SaveSphereVaultStatus, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.unlock, body: options?.client === undefined ? {} : { client: options.client } }, auth),
    saveSphereVaultUnlockWithRecovery: (auth, recoveryKey) => call(SaveSphereVaultStatus, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.unlockRecovery, body: { recoveryKey } }, auth),
    saveSphereVaultLock: (auth, options) => call(SaveSphereVaultLockResponse, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.lock, body: { ...(options?.client === undefined ? {} : { client: options.client }), ...(options?.reason === undefined ? {} : { reason: options.reason }) } }, auth),
    saveSphereVaultMintToken: (auth, password, options) => call(SaveSphereVaultTokenResponse, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.token, body: { password, ...(options?.ttlSeconds === undefined ? {} : { ttlSeconds: options.ttlSeconds }) } }, auth),
    saveSphereVaultCreateItem: (auth, body) => call(SaveSphereVaultItem, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.items, body }, auth),
    saveSphereVaultListItems: (auth, options) => call(SaveSphereVaultListResponse, { method: 'GET', path: `${HUB_SAVESPHERE_VAULT_PATHS.items}${queryOf({ trashed: options?.trashed })}` }, auth),
    saveSphereVaultGetItem: (auth, id) => call(SaveSphereVaultItem, { method: 'GET', path: saveSphereVaultItemPath(id) }, auth),
    saveSphereVaultUpdateItem: (auth, id, body) => call(SaveSphereVaultUpdateResponse, { method: 'PATCH', path: saveSphereVaultItemPath(id), body }, auth),
    saveSphereVaultTrashItem: (auth, id) => call(SaveSphereVaultItemSummary, { method: 'POST', path: saveSphereVaultItemTrashPath(id), body: {} }, auth),
    saveSphereVaultRestoreItem: (auth, id) => call(SaveSphereVaultItemSummary, { method: 'POST', path: saveSphereVaultItemRestorePath(id), body: {} }, auth),
    saveSphereVaultListRevisions: (auth, id) => call(SaveSphereVaultRevisionsResponse, { method: 'GET', path: saveSphereVaultRevisionsPath(id) }, auth),
    saveSphereVaultGetRevision: (auth, id, revision) => call(SaveSphereVaultItem, { method: 'GET', path: saveSphereVaultRevisionPath(id, revision) }, auth),
    saveSphereVaultListFiles: (auth, id) => call(SaveSphereVaultFileListResponse, { method: 'GET', path: saveSphereVaultFilesPath(id) }, auth),
    saveSphereVaultBeginFile: (auth, id, body) => call(SaveSphereVaultFileBeginResponse, { method: 'POST', path: saveSphereVaultFilesPath(id), body }, auth),
    saveSphereVaultPutFileChunk: (auth, id, fileId, index, bytes) => call(SaveSphereVaultFileChunkAck, { method: 'PUT', path: saveSphereVaultFileChunkPath(id, fileId, index), body: { data: bytesToBase64(bytes) } }, auth),
    saveSphereVaultCompleteFile: (auth, id, fileId) => call(SaveSphereVaultFile, { method: 'POST', path: saveSphereVaultFileCompletePath(id, fileId), body: {} }, auth),
    saveSphereVaultGetFileChunk: async (auth, id, fileId, index) => base64ToBytes((await call(SaveSphereVaultFileChunk, { method: 'GET', path: saveSphereVaultFileChunkPath(id, fileId, index) }, auth)).data),
    saveSphereVaultDeleteFilePreview: (auth, id, fileId) => call(SaveSphereVaultFileDeletePreview, { method: 'POST', path: saveSphereVaultFileDeletePreviewPath(id, fileId), body: {} }, auth),
    saveSphereVaultDeleteFile: (auth, id, fileId, confirmToken) => call(SaveSphereVaultFileDeleteResponse, { method: 'POST', path: saveSphereVaultFileDeletePath(id, fileId), body: { confirmToken } }, auth),
    saveSphereVaultSearch: (auth, q, options) => call(SaveSphereVaultListResponse, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.search, body: { q, ...options } }, auth),
    saveSphereVaultCopyField: (auth, id, field) => call(SaveSphereVaultCopyResponse, { method: 'POST', path: saveSphereVaultItemCopyPath(id), body: { field } }, auth),
    saveSphereVaultRotate: (auth) => call(SaveSphereVaultRotateResponse, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.rotate, body: {} }, auth),
    saveSphereVaultDestroyPreview: (auth) => call(SaveSphereVaultDestroyPreview, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.destroyPreview, body: {} }, auth),
    saveSphereVaultDestroy: (auth, confirmToken) => call(SaveSphereVaultDestroyResponse, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.destroy, body: { confirmToken } }, auth),
    saveSphereVaultMovePreview: (auth, itemId) => call(SaveSphereVaultMovePreview, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.movePreview, body: { itemId } }, auth),
    saveSphereVaultMove: (auth, body) => call(SaveSphereVaultMoveResponse, { method: 'POST', path: HUB_SAVESPHERE_VAULT_PATHS.move, body }, auth),

    syncPush: (auth, ops, options) => call(SyncPushResponse, { method: 'POST', path: `${P}${SYNC_PATHS.push}`, body: pushBody(ops, options) }, auth),
    syncChanges: async (auth, after, limit, categories) => {
      const qs = new URLSearchParams({ after: String(after), ...(limit !== undefined ? { limit: String(limit) } : {}) });
      if (categories !== undefined) { assertSyncCategories(categories); qs.set('categories', categories.join(',')); }
      return call(SyncChangesResponse, { method: 'GET', path: `${P}${SYNC_PATHS.changes}?${qs.toString()}` }, auth);
    },
    syncSnapshot: async (auth, page) => {
      const qs = new URLSearchParams();
      if (page?.afterType !== undefined) qs.set('afterType', page.afterType);
      if (page?.afterId !== undefined) qs.set('afterId', page.afterId);
      if (page?.limit !== undefined) qs.set('limit', String(page.limit));
      if (page?.categories !== undefined) { assertSyncCategories(page.categories); qs.set('categories', page.categories.join(',')); }
      const query = qs.toString();
      return call(SyncSnapshotResponse, { method: 'GET', path: `${P}${SYNC_PATHS.snapshot}${query ? `?${query}` : ''}` }, auth);
    },
    syncReportState: (auth, report) => call(SyncStateResponse, { method: 'PUT', path: `${P}${SYNC_PATHS.state}`, body: report }, auth),
    syncSummary: (auth) => call(SyncSummary, { method: 'GET', path: `${P}${SYNC_PATHS.summary}` }, auth),
    syncClearPreview: (auth) => call(SyncClearPreview, { method: 'POST', path: `${P}${SYNC_PATHS.clearPreview}` }, auth),
    syncClear: (auth, confirmationId) => call(SyncClearResponse, { method: 'POST', path: `${P}${SYNC_PATHS.clear}`, body: { confirmationId } }, auth),

    webAttach: (body) => call(WebAttachResponse, { method: 'POST', path: `${P}${WEB_PATHS.attach}`, body }),
    webSnapshot: (page) => {
      const qs = new URLSearchParams();
      if (page?.afterType !== undefined) qs.set('afterType', page.afterType);
      if (page?.afterId !== undefined) qs.set('afterId', page.afterId);
      if (page?.limit !== undefined) qs.set('limit', String(page.limit));
      const query = qs.toString();
      return call(SyncSnapshotResponse, { method: 'GET', path: `${P}${WEB_PATHS.snapshot}${query ? `?${query}` : ''}` });
    },
    webChanges: (after, limit) => {
      const qs = new URLSearchParams({ after: String(after), ...(limit !== undefined ? { limit: String(limit) } : {}) });
      return call(SyncChangesResponse, { method: 'GET', path: `${P}${WEB_PATHS.changes}?${qs.toString()}` });
    },
    webPush: (ops, options) => call(SyncPushResponse, { method: 'POST', path: `${P}${WEB_PATHS.push}`, body: pushBody(ops, options) }),
    webState: (report) => call(SyncStateResponse, { method: 'PUT', path: `${P}${WEB_PATHS.state}`, body: report }),
    webAccessGet: () => call(WebAccessResponse, { method: 'GET', path: `${P}${WEB_PATHS.access}` }),
    webAccessSet: (category, enabled) => call(WebAccessResponse, { method: 'PUT', path: `${P}${WEB_PATHS.access}`, body: { category, enabled } }),
  };
}
