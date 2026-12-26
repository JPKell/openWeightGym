# Parity ledger

One row per feature of openWeightGym, so every migration phase can show nothing was lost
(`~/repos/galaxy-standards/audit/migrate-openweightgym.md`, phase 0). Written by
`scripts/parity-ledger.py` from `docs/migration/routes.json` (`scripts/inventory-routes.py`), the
navigation, the settings catalogue, the abilities, the commands and the background jobs.

- **Tests**: test files that name the feature (its path, name or command). A path built at run time
  in a test is not seen, so "none" means "none found by name", to be checked before writing one.
- **New home**: where the plan moves it, with the phase.
- **Ported**, **Verified live**, **Notes**: kept by hand. Regenerating keeps them by row id. Mark
  "Ported" with the commit, "Verified live" with the date checked on k-srv or the node, and a bug
  that is not fixed during the move as "known, unchanged" in Notes (rule 1).

1492 features; 16 without a test that names them.

## Summary

| Section | Features | Without a test |
|---|---:|---:|
| Pages | 89 | 0 |
| Routes: audio-runtime | 5 | 0 |
| Routes: image-runtime | 5 | 0 |
| Routes: loadcoach | 101 | 0 |
| Routes: plugin-worker | 10 | 0 |
| Routes: spotter | 8 | 0 |
| Routes: toollocker | 6 | 0 |
| Routes: turnstile | 255 | 0 |
| Routes: voice | 8 | 0 |
| Routes: voice-gateway | 13 | 0 |
| Routes: weightroom | 387 | 0 |
| Settings | 346 | 0 |
| Abilities | 38 | 0 |
| Commands | 80 | 0 |
| Background jobs | 27 | 0 |
| Installer paths | 114 | 16 |

## Pages

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `page /chat` | Interact → Chat & analysis: `/chat` | weightroom | fake_llama_server, test_account_settings, test_alembic_history +76 | React page (11) |  |  |  |
| `page /chat/tools` | Interact → Chat & analysis: `/chat/tools` | weightroom | test_tool_chat_browser | React page (11) |  |  |  |
| `page /voice` | Interact → Chat & analysis: `/voice` | weightroom | test_account_settings, test_api_guide, test_audio_install_targets +53 | React page (11) |  |  |  |
| `page /chat/classifier` | Interact → Chat & analysis: `/chat/classifier` | weightroom | test_classifier_browser, test_classifiers | React page (11) |  |  |  |
| `page /chat/images` | Interact → Images: `/chat/images` | weightroom | test_generation_canvas, test_image_compare, test_mirrorwall +4 | React page (11) |  |  |  |
| `page /chat/extraction` | Interact → Images: `/chat/extraction` | weightroom | test_extraction_browser, test_platform_services, test_qa_followthrough | React page (11) |  |  |  |
| `page /chat/video` | Interact → Video: `/chat/video` | weightroom | test_ui_consistency, test_video_pages | React page (11) |  |  |  |
| `page /chat/speech` | Interact → Audio: `/chat/speech` | weightroom | test_platform_services, test_soundroom, test_soundroom_browser +3 | React page (11) |  |  |  |
| `page /chat/transcribe` | Interact → Audio: `/chat/transcribe` | weightroom | test_audio_translations_browser, test_platform_services, test_soundroom +3 | React page (11) |  |  |  |
| `page /chat/music` | Interact → Audio: `/chat/music` | weightroom | test_account_settings, test_platform_services, test_soundroom +3 | React page (11) |  |  |  |
| `page /chat/sounds` | Interact → Audio: `/chat/sounds` | weightroom | test_platform_services, test_soundroom, test_soundroom_browser +2 | React page (11) |  |  |  |
| `page /voice/desktop` | Interact → Desktop apps: `/voice/desktop` | weightroom | test_benchmark_pages, test_platform_services, test_ui_consistency +2 | React page (11) |  |  |  |
| `page /models` | Models → Catalogue: `/models` | weightroom | fake_hub, fake_llama_server, front_helpers +157 | React page (11) |  |  |  |
| `page /models/images` | Models → Catalogue: `/models/images` | weightroom | test_gpu_inventory, test_image_install_docker, test_image_studio +5 | React page (11) |  |  |  |
| `page /models/video` | Models → Catalogue: `/models/video` | weightroom | test_alert_guidance, test_ui_consistency, test_video_pages | React page (11) |  |  |  |
| `page /models/audio` | Models → Catalogue: `/models/audio` | weightroom | test_audio_model_install_browser, test_audio_models_browser, test_console_polish +9 | React page (11) |  |  |  |
| `page /cloud-apis` | Models → Catalogue: `/cloud-apis` | weightroom | test_alert_guidance, test_bookmarkable_views, test_cloud_apis_browser +4 | React page (11) |  |  |  |
| `page /models/images/samplers` | Models → Image setup: `/models/images/samplers` | weightroom | test_mirrorwall, test_navigation, test_sampler_comparison | React page (11) |  |  |  |
| `page /models/image-workflows` | Models → Image setup: `/models/image-workflows` | weightroom | test_image_workflow_page, test_mirrorwall | React page (11) |  |  |  |
| `page /roles` | Models → Routing & capacity: `/roles` | weightroom | test_backups, test_database_consolidation, test_database_migration +11 | React page (11) |  |  |  |
| `page /dry-fit` | Models → Routing & capacity: `/dry-fit` | weightroom | test_fit_browser, test_fit_page, test_loadouts_browser +4 | React page (11) |  |  |  |
| `page /files` | Models → Files & provenance: `/files` | weightroom | test_app, test_audio_model_install_browser, test_audio_models_browser +49 | React page (11) |  |  |  |
| `page /fingerprints` | Models → Files & provenance: `/fingerprints` | weightroom | test_app, test_fingerprints, test_navigation +2 | React page (11) |  |  |  |
| `page /hub` | Models → Downloads: `/hub` | weightroom | test_app, test_front_artifacts, test_mirrorwall +7 | React page (11) |  |  |  |
| `page /civitai` | Models → Downloads: `/civitai` | weightroom | test_front_artifacts, test_mirrorwall, test_model_discovery +6 | React page (11) |  |  |  |
| `page /benchmarks/runs` | Benchmark → Run benchmarks: `/benchmarks/runs` | weightroom | test_benchmark_browser, test_benchmark_lanes, test_benchmark_pages +9 | React page (11) |  |  |  |
| `page /benchmarks/node-measurements` | Benchmark → Run benchmarks: `/benchmarks/node-measurements` | weightroom | test_benchmark_browser, test_benchmark_pages, test_console_pages +8 | React page (11) |  |  |  |
| `page /benchmarks/results` | Benchmark → Results: `/benchmarks/results` | weightroom | test_benchmark_browser, test_benchmark_pages, test_benchmark_results +8 | React page (11) |  |  |  |
| `page /benchmarks/compare` | Benchmark → Results: `/benchmarks/compare` | weightroom | test_benchmark_browser, test_benchmark_pages, test_embedding_benchmarks +2 | React page (11) |  |  |  |
| `page /collections` | Benchmark → Test assets: `/collections` | weightroom | test_chat_migration, test_collection_pages, test_collections +5 | React page (11) |  |  |  |
| `page /workflows` | Benchmark → Test assets: `/workflows` | weightroom | test_api_guide, test_chat_migration, test_default_node_inventory +15 | React page (11) |  |  |  |
| `page /benchmarks/manage` | Benchmark → Administration: `/benchmarks/manage` | weightroom | test_benchmark_manage_browser, test_benchmark_pages, test_paired_json +3 | React page (11) |  |  |  |
| `page /usage` | Logs → Overview: `/usage` | weightroom | fake_llama_server, plugin_helpers, test_allowances +35 | React page (11) |  |  |  |
| `page /reliability` | Logs → Overview: `/reliability` | weightroom | test_alert_guidance, test_console_pages, test_database_consolidation +6 | React page (11) |  |  |  |
| `page /requests` | Logs → Model activity: `/requests` | weightroom | test_alert_guidance, test_allowances, test_app +26 | React page (11) |  |  |  |
| `page /batches` | Logs → Model activity: `/batches` | weightroom | test_batch_history, test_batches, test_batches_browser +12 | React page (11) |  |  |  |
| `page /responses` | Logs → Model activity: `/responses` | weightroom | test_api_guide, test_database_operations, test_docs_help +12 | React page (11) |  |  |  |
| `page /log` | Logs → Diagnostics: `/log` | weightroom | test_alert_guidance, test_app, test_batch_history +24 | React page (11) |  |  |  |
| `page /plugins/activity` | Logs → Diagnostics: `/plugins/activity` | weightroom | test_console_pages, test_plugin_activity, test_plugin_front +2 | React page (11) |  |  |  |
| `page /output` | Logs → Diagnostics: `/output` | weightroom | plugin_helpers, test_alert_guidance, test_app +43 | React page (11) |  |  |  |
| `page /status` | System → Monitoring: `/status` | weightroom | fake_llama_server, front_helpers, test_account_settings +119 | React page (11) |  |  |  |
| `page /telemetry` | System → Monitoring: `/telemetry` | weightroom | test_alert_guidance, test_backups, test_console_pages +14 | React page (11) |  |  |  |
| `page /alerts` | System → Monitoring: `/alerts` | weightroom | test_alert_desk, test_alert_guidance, test_alerts +6 | React page (11) |  |  |  |
| `page /system/components` | System → Services: `/system/components` | weightroom | test_components, test_voice_status_page | React page (11) |  |  |  |
| `page /system/voice/telephone` | System → Services: `/system/voice/telephone` | weightroom | test_ui_consistency, test_voice_admin_workspace, test_voice_phone_access +3 | React page (11) |  |  |  |
| `page /system/voice/status` | System → Services: `/system/voice/status` | weightroom | test_ui_consistency, test_voice_status_page | React page (11) |  |  |  |
| `page /schedules` | System → Automation: `/schedules` | weightroom | test_bookmarkable_views, test_front_tasks, test_installer +7 | React page (11) |  |  |  |
| `page /databases` | System → Data & recovery: `/databases` | weightroom | test_data_fingerprint, test_database_admin, test_database_console +6 | React page (11) |  |  |  |
| `page /backups` | System → Data & recovery: `/backups` | weightroom | test_alerts, test_backups, test_console_browser +14 | React page (11) |  |  |  |
| `page /apps` | Apps → Monitoring: `/apps` | weightroom | front_helpers, test_compose_mode, test_sso +3 | React page (11) |  |  |  |
| `page /settings` | Settings → Platform: `/settings` | weightroom | front_helpers, plugin_helpers, test_alerts +125 | React page (11) |  |  |  |
| `page /settings/requests` | Settings → Platform: `/settings/requests` | weightroom | test_node_choice, test_setting_admission, test_settings_restart +2 | React page (11) |  |  |  |
| `page /settings/retention` | Settings → Platform: `/settings/retention` | weightroom | test_setting_chat_retention, test_settings_workspace, test_ui_consistency | React page (11) |  |  |  |
| `page /settings/alerts` | Settings → Platform: `/settings/alerts` | weightroom | test_setting_notifications, test_settings_workspace, test_ui_consistency | React page (11) |  |  |  |
| `page /settings/limits` | Settings → Platform: `/settings/limits` | weightroom | test_setting_limits, test_ui_consistency | React page (11) |  |  |  |
| `page /settings/downloads` | Settings → Platform: `/settings/downloads` | weightroom | test_setting_downloads, test_ui_consistency | React page (11) |  |  |  |
| `page /settings/machine` | Settings → Platform: `/settings/machine` | weightroom | test_console_browser, test_settings_history, test_settings_machine +2 | React page (11) |  |  |  |
| `page /settings/history` | Settings → Platform: `/settings/history` | weightroom | test_parity_characterisation, test_setting_downloads, test_setting_notifications +2 | React page (11) |  |  |  |
| `page /compute-nodes` | Settings → Platform: `/compute-nodes` | weightroom | front_helpers, test_cards, test_compute_nodes_browser +11 | React page (11) |  |  |  |
| `page /settings/security` | Settings → Access & spending: `/settings/security` | weightroom | test_setting_security, test_ui_consistency | React page (11) |  |  |  |
| `page /users` | Settings → Access & spending: `/users` | weightroom | front_helpers, test_app, test_backups +17 | React page (11) |  |  |  |
| `page /groups` | Settings → Access & spending: `/groups` | weightroom | front_helpers, test_app, test_benchmark_pages +29 | React page (11) |  |  |  |
| `page /allowances` | Settings → Access & spending: `/allowances` | weightroom | test_allowances, test_console_pages, test_setting_spending +1 | React page (11) |  |  |  |
| `page /tools` | Settings → Tools & plugins: `/tools` | weightroom | fake_llama_server, front_helpers, test_app +56 | React page (11) |  |  |  |
| `page /plugins` | Settings → Tools & plugins: `/plugins` | weightroom | plugin_helpers, test_api_guide, test_backups +13 | React page (11) |  |  |  |
| `page /settings/image` | Settings → Media: `/settings/image` | weightroom | test_front_artifacts, test_model_image_settings, test_model_image_settings_browser +2 | React page (11) |  |  |  |
| `page /settings/video` | Settings → Media: `/settings/video` | weightroom | test_ui_consistency, test_video_pages | React page (11) |  |  |  |
| `page /system/audio` | Settings → Media: `/system/audio` | weightroom | test_front_artifacts, test_platform_services, test_settings_filters +2 | React page (11) |  |  |  |
| `page /system/voice` | Settings → Media: `/system/voice` | weightroom | test_front_artifacts, test_platform_services, test_ui_consistency +3 | React page (11) |  |  |  |
| `page /docs` | Docs → : `/docs` | weightroom | test_baseline_capture, test_console_pages, test_doc_markdown +10 | React page (11) |  |  |  |
| `page /docs/system` | Docs → Reference: `/docs/system` | weightroom | test_console_pages, test_doc_markdown, test_docs_browser +1 | React page (11) |  |  |  |
| `page /docs/api` | Docs → Reference: `/docs/api` | weightroom | test_console_pages, test_doc_markdown, test_docs_help +4 | React page (11) |  |  |  |
| `page /docs/modules` | Docs → Reference: `/docs/modules` | weightroom | test_console_pages, test_doc_markdown | React page (11) |  |  |  |
| `page /docs/getting-started` | Docs → Guides: `/docs/getting-started` | weightroom | test_console_pages, test_docs_library, test_docs_tools | React page (11) |  |  |  |
| `page /docs/web-app` | Docs → Guides: `/docs/web-app` | weightroom | test_console_pages, test_docs_library, test_docs_tools +1 | React page (11) |  |  |  |
| `page /docs/model-guides` | Docs → Guides: `/docs/model-guides` | weightroom | test_parity_characterisation | React page (11) |  |  |  |
| `page /docs/monitoring` | Docs → Guides: `/docs/monitoring` | weightroom | test_parity_characterisation | React page (11) |  |  |  |
| `page /docs/administration` | Docs → Guides: `/docs/administration` | weightroom | test_parity_characterisation | React page (11) |  |  |  |
| `page /docs/benchmarks` | Docs → Guides: `/docs/benchmarks` | weightroom | test_parity_characterisation | React page (11) |  |  |  |
| `page /docs/operations` | Docs → Guides: `/docs/operations` | weightroom | test_parity_characterisation | React page (11) |  |  |  |
| `page /docs/data` | Docs → Guides: `/docs/data` | weightroom | test_parity_characterisation | React page (11) |  |  |  |
| `page /docs/code` | Docs → Development: `/docs/code` | weightroom | test_docs_browser, test_docs_library | React page (11) |  |  |  |
| `page /account` | My account → Profile: `/account` | weightroom | test_account_designs, test_account_settings, test_console_browser +26 | React page (11) |  |  |  |
| `page /account/keys` | My account → Profile: `/account/keys` | weightroom | test_account_settings, test_console_browser, test_console_pages +5 | React page (11) |  |  |  |
| `page /account/appearance` | My account → Preferences: `/account/appearance` | weightroom | test_account_settings, test_console_browser, test_console_pages +9 | React page (11) |  |  |  |
| `page /account/audio` | My account → Preferences: `/account/audio` | weightroom | test_account_settings, test_console_pages, test_platform_services +2 | React page (11) |  |  |  |
| `page /account/workspace` | My account → Preferences: `/account/workspace` | weightroom | test_account_settings, test_console_pages, test_mirrorwall +1 | React page (11) |  |  |  |
| `page /account/privacy` | My account → Preferences: `/account/privacy` | weightroom | test_account_settings, test_console_pages, test_rebrand +2 | React page (11) |  |  |  |
| `page /account/logs` | My account → Activity: `/account/logs` | weightroom | test_account_settings, test_console_pages, test_dashboard +4 | React page (11) |  |  |  |

## Routes: audio-runtime

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `audio-runtime GET /health` | `GET /health` (JSON) | soundroom/runtime.py:524 | fake_llama_server, test_app, test_database_admin +15 | FastAPI router, same path (7) |  |  |  |
| `audio-runtime POST /v1/audio/diarizations` | `POST /v1/audio/diarizations` (JSON) | soundroom/runtime.py:701 | test_source_docs, test_transcription_jobs | FastAPI router, same path (7) |  |  |  |
| `audio-runtime POST /v1/audio/generations` | `POST /v1/audio/generations` (JSON, stream) | soundroom/runtime.py:707 | test_hosted_front, test_platform_services, test_soundroom +3 | FastAPI router, same path (7) |  |  |  |
| `audio-runtime POST /v1/audio/speech` | `POST /v1/audio/speech` (JSON) | soundroom/runtime.py:682 | test_platform_services, test_realtime, test_soundroom +2 | FastAPI router, same path (7) |  |  |  |
| `audio-runtime POST /v1/audio/transcriptions` | `POST /v1/audio/transcriptions` (JSON) | soundroom/runtime.py:701 | test_platform_services, test_realtime, test_soundroom +1 | FastAPI router, same path (7) |  |  |  |

## Routes: image-runtime

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `image-runtime GET /health` | `GET /health` (JSON) | mirrorwall/runtime.py:760 | fake_llama_server, test_app, test_database_admin +15 | FastAPI router, same path (7) |  |  |  |
| `image-runtime POST /load` | `POST /load` (JSON) | mirrorwall/runtime.py:764 | fake_llama_server, test_alerts, test_app +70 | FastAPI router, same path (7) |  |  |  |
| `image-runtime POST /v1/images/edits` | `POST /v1/images/edits` (JSON, stream) | mirrorwall/runtime.py:781 | test_api_guide, test_generation_canvas, test_image_workflow_run +3 | FastAPI router, same path (7) |  |  |  |
| `image-runtime POST /v1/images/generations` | `POST /v1/images/generations` (JSON, stream) | mirrorwall/runtime.py:781 | test_generation_canvas, test_image_job_order, test_image_workflow_run +8 | FastAPI router, same path (7) |  |  |  |
| `image-runtime POST /v1/videos/generations` | `POST /v1/videos/generations` (JSON, stream) | mirrorwall/runtime.py:781 | test_qualification, test_video_api, test_video_requests | FastAPI router, same path (7) |  |  |  |

## Routes: loadcoach

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `loadcoach DELETE /loadcoach/hold/{name:path}` | `DELETE /loadcoach/hold/{name:path}` (JSON) | loadcoach/app.py:1408 | test_cards, test_gpu_inventory, test_hold +2 | FastAPI router, same path (7) |  |  |  |
| `loadcoach DELETE /loadcoach/holds/{identifier}` | `DELETE /loadcoach/holds/{identifier}` (JSON; needs hold) | loadcoach/app.py:1376 | test_context, test_model_residency | FastAPI router, same path (7) |  |  |  |
| `loadcoach DELETE /loadcoach/models/{name:path}` | `DELETE /loadcoach/models/{name:path}` (JSON; needs manage-models) | loadcoach/app.py:2717 | test_app, test_front_tasks, test_inference_engines +7 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/alert-evidence` | `GET /loadcoach/alert-evidence` (JSON; needs manage-settings, mirror-users) | loadcoach/app.py:1488 | test_alerts, test_turnstile, test_weightroom | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/audio/families` | `GET /loadcoach/audio/families` (JSON; needs manage-models) | soundroom/packages.py:237 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/audio/packages` | `GET /loadcoach/audio/packages` (JSON; needs manage-models) | soundroom/packages.py:237 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/backups` | `GET /loadcoach/backups` (JSON; needs manage-settings) | loadcoach/app.py:3191 | test_backups, test_schedule_wake | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/backups/{backup_id}` | `GET /loadcoach/backups/{backup_id}` (JSON; needs manage-settings) | loadcoach/app.py:3242 | test_backups, test_default_node_inventory, test_node_backups | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/backups/{backup_id}/archive` | `GET /loadcoach/backups/{backup_id}/archive` (file; needs manage-settings) | loadcoach/app.py:3250 | test_backups, test_node_backups | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/batches` | `GET /loadcoach/batches` (JSON; needs see-all) | loadcoach/app.py:2848 | test_batches | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/cards` | `GET /loadcoach/cards` (JSON; needs manage-settings) | loadcoach/app.py:3003 | test_cards, test_gpu_inventory, test_integrated_gpus +1 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/classifier-conversions` | `GET /loadcoach/classifier-conversions` (JSON) | loadcoach/app.py:2282 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/classifier-tools` | `GET /loadcoach/classifier-tools` (JSON) | loadcoach/app.py:2282 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/components` | `GET /loadcoach/components` (JSON; needs manage-settings) | loadcoach/app.py:2267 | test_components | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/database-operations/{operation:path}` | `GET /loadcoach/database-operations/{operation:path}` (other; needs manage-settings) | loadcoach/app.py:3431 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/databases` | `GET /loadcoach/databases` (JSON; needs manage-settings) | loadcoach/app.py:3389 | test_database_admin | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/databases/health` | `GET /loadcoach/databases/health` (JSON; needs manage-settings) | loadcoach/app.py:3416 | test_database_admin | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/databases/{database}/dump` | `GET /loadcoach/databases/{database}/dump` (file; needs manage-settings) | loadcoach/app.py:3437 | test_database_admin | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/diagnostics/{entry:int}` | `GET /loadcoach/diagnostics/{entry:int}` (JSON) | loadcoach/app.py:1601 | test_two_machines | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/download-credentials` | `GET /loadcoach/download-credentials` (JSON; needs manage-settings) | loadcoach/app.py:2054 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/downloads` | `GET /loadcoach/downloads` (JSON; needs manage-models) | loadcoach/app.py:2127 | test_app, test_front_artifacts, test_setting_downloads | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/engines` | `GET /loadcoach/engines` (JSON; needs manage-models, manage-settings) | loadcoach/app.py:2257 | test_inference_engines, test_model_install, test_shared_model_settings +1 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/facts` | `GET /loadcoach/facts` (JSON) | loadcoach/app.py:498 | test_hosted_front, test_inference_engines, test_observability +2 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/file` | `GET /loadcoach/file` (JSON; needs manage-models) | loadcoach/app.py:2007 | test_app, test_front_artifacts | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/files` | `GET /loadcoach/files` (JSON; needs manage-models) | loadcoach/app.py:1726 | test_app, test_file_index, test_file_library +3 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/files/content` | `GET /loadcoach/files/content` (file; needs manage-models) | loadcoach/app.py:1950 | test_model_install | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/files/hash` | `GET /loadcoach/files/hash` (JSON; needs manage-models) | loadcoach/app.py:1940 | test_model_install, test_shared_model_settings | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/files/mounted` | `GET /loadcoach/files/mounted` (JSON; needs manage-models) | loadcoach/app.py:1931 | test_app | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/fingerprints` | `GET /loadcoach/fingerprints` (JSON; needs manage-models) | loadcoach/app.py:2650 | test_app | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/flags` | `GET /loadcoach/flags` (JSON; needs manage-models) | loadcoach/app.py:2315 | test_app, test_inference_engines | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/holds` | `GET /loadcoach/holds` (JSON) | loadcoach/app.py:1371 | test_context, test_model_residency | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/holds/{identifier}` | `GET /loadcoach/holds/{identifier}` (JSON; needs hold) | loadcoach/app.py:1376 | test_context, test_model_residency | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/hub` | `GET /loadcoach/hub` (JSON; needs manage-models) | loadcoach/app.py:2077 | test_app, test_front_artifacts, test_setting_downloads | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/loadouts` | `GET /loadcoach/loadouts` (JSON; needs load, manage-models) | loadcoach/app.py:2457 | test_node_loadouts, test_turnstile, test_two_machines | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/me` | `GET /loadcoach/me` (JSON) | loadcoach/app.py:1187 | test_account_settings, test_app, test_app_view +33 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/model-setup` | `GET /loadcoach/model-setup` (JSON; needs manage-models) | loadcoach/app.py:2360 | test_model_setup, test_shared_model_presets, test_shared_model_settings | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/models` | `GET /loadcoach/models` (JSON; needs manage-models) | loadcoach/app.py:1632 | test_app, test_batches, test_benchmarks +13 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/peek/{entry:int}` | `GET /loadcoach/peek/{entry:int}` (JSON) | loadcoach/app.py:1609 | test_app, test_default_node_inventory, test_observability +2 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/plugins/mirror` | `GET /loadcoach/plugins/mirror` (JSON; needs mirror-users) | loadcoach/app.py:2788 | test_app, test_plugin_front, test_turnstile +1 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/probe-environment` | `GET /loadcoach/probe-environment` (JSON) | loadcoach/tasks.py:125 | test_benchmarks, test_front_tasks, test_postgresql +2 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/probe-subject/{name:path}` | `GET /loadcoach/probe-subject/{name:path}` (JSON; needs benchmark) | loadcoach/tasks.py:138 | test_postgresql, test_strata_integration | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/retired-models` | `GET /loadcoach/retired-models` (JSON; needs manage-models) | loadcoach/app.py:2663 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/settings` | `GET /loadcoach/settings` (JSON; needs manage-settings) | loadcoach/app.py:2987 | test_app, test_front_tasks, test_front_toollocker +5 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/settings/{program}/changes` | `GET /loadcoach/settings/{program}/changes` (JSON; needs follow-settings, manage-settings) | loadcoach/app.py:3089 | test_app, test_front_tasks, test_observability | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/status` | `GET /loadcoach/status` (JSON) | loadcoach/app.py:1180 | test_app, test_batches, test_benchmark_server_cleanup +46 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/tasks/{number}` | `GET /loadcoach/tasks/{number}` (JSON) | loadcoach/tasks.py:216 | test_default_node_inventory, test_parity_characterisation, test_source_docs | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/tools` | `GET /loadcoach/tools` (JSON; needs manage-settings) | loadcoach/app.py:2991 | test_front_toollocker | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /loadcoach/video-conversions` | `GET /loadcoach/video-conversions` (JSON; needs manage-models) | loadcoach/app.py:2299 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /v1/batches` | `GET /v1/batches` (JSON; needs see-all) | loadcoach/app.py:2848 | test_batches, test_batches_browser, test_console_pages +5 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /v1/batches/{number}` | `GET /v1/batches/{number}` (JSON; needs stop) | loadcoach/app.py:2854 | test_app, test_batches, test_hosted_front +2 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /v1/models` | `GET /v1/models` (JSON) | loadcoach/app.py:461 | fake_llama_server, test_api_guide, test_app +56 | FastAPI router, same path (7) |  |  |  |
| `loadcoach GET /v1/models/{name:path}` | `GET /v1/models/{name:path}` (JSON) | loadcoach/app.py:602 | model_form, test_api_guide, test_app +12 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/audio/packages` | `POST /loadcoach/audio/packages` (JSON; needs manage-models) | soundroom/packages.py:244 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/backups` | `POST /loadcoach/backups` (JSON; needs manage-settings) | loadcoach/app.py:3207 | test_backups, test_schedule_wake | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/cards` | `POST /loadcoach/cards` (JSON; needs manage-settings) | loadcoach/app.py:3025 | test_cards, test_gpu_inventory, test_integrated_gpus +1 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/classifier-conversions` | `POST /loadcoach/classifier-conversions` (JSON) | loadcoach/app.py:2282 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/classifier-tools` | `POST /loadcoach/classifier-tools` (JSON) | loadcoach/app.py:2282 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/clear` | `POST /loadcoach/clear` (JSON; needs clear-line) | loadcoach/app.py:1553 | test_app, test_two_machines | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/database-operations/{operation:path}` | `POST /loadcoach/database-operations/{operation:path}` (other; needs manage-settings) | loadcoach/app.py:3431 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/download-credentials` | `POST /loadcoach/download-credentials` (JSON; needs manage-settings) | loadcoach/app.py:2054 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/downloads` | `POST /loadcoach/downloads` (JSON; needs manage-models) | loadcoach/app.py:2150 | test_app, test_front_artifacts, test_setting_downloads | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/downloads/discard` | `POST /loadcoach/downloads/discard` (JSON; needs manage-models) | loadcoach/app.py:2234 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/downloads/stop` | `POST /loadcoach/downloads/stop` (JSON; needs manage-models) | loadcoach/app.py:2220 | test_setting_downloads | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/drain` | `POST /loadcoach/drain` (JSON; needs drain) | loadcoach/app.py:1457 | test_app, test_batches, test_hold +2 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/files/copy` | `POST /loadcoach/files/copy` (JSON; needs manage-models) | loadcoach/app.py:1810 | test_app | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/files/copy-mounted` | `POST /loadcoach/files/copy-mounted` (JSON; needs manage-models) | loadcoach/app.py:1877 | test_app | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/files/delete` | `POST /loadcoach/files/delete` (JSON; needs manage-models) | loadcoach/app.py:1984 | test_app, test_file_index | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/files/move` | `POST /loadcoach/files/move` (JSON; needs manage-models) | loadcoach/app.py:1778 | test_app | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/front-probes` | `POST /loadcoach/front-probes` (JSON; needs benchmark) | loadcoach/tasks.py:314 | test_front_tasks | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/front-probes/{number}/interrupt` | `POST /loadcoach/front-probes/{number}/interrupt` (JSON) | loadcoach/tasks.py:374 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/hold` | `POST /loadcoach/hold` (JSON; needs hold) | loadcoach/app.py:1233 | test_app, test_cards, test_gpu_inventory +6 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/holds` | `POST /loadcoach/holds` (JSON; needs hold) | loadcoach/app.py:1288 | test_context, test_model_residency | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/holds/{identifier}` | `POST /loadcoach/holds/{identifier}` (JSON; needs hold) | loadcoach/app.py:1376 | test_context, test_model_residency | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/images/check` | `POST /loadcoach/images/check` (JSON; needs manage-models) | loadcoach/app.py:2139 | test_image_library_check | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/loadouts` | `POST /loadcoach/loadouts` (JSON; needs load, manage-models) | loadcoach/app.py:2457 | test_node_loadouts, test_turnstile, test_two_machines | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/lock` | `POST /loadcoach/lock` (JSON; needs lock) | loadcoach/app.py:1499 | test_app, test_cards, test_model_lock +1 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/machine-key` | `POST /loadcoach/machine-key` (JSON; needs manage-settings) | loadcoach/app.py:2766 | test_machine_key | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/model-forget-measure` | `POST /loadcoach/model-forget-measure` (JSON; needs manage-models) | loadcoach/app.py:2674 | test_app | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/model-lock` | `POST /loadcoach/model-lock` (JSON; needs unload) | loadcoach/app.py:1420 | test_model_lock, test_model_setup, test_two_machines | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/model-measure-all` | `POST /loadcoach/model-measure-all` (JSON; needs manage-models) | loadcoach/app.py:2611 | test_app, test_batches | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/model-rename` | `POST /loadcoach/model-rename` (JSON; needs manage-models) | loadcoach/app.py:2689 | test_app, test_front_chat, test_front_tasks +5 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/model-setup` | `POST /loadcoach/model-setup` (JSON; needs manage-models) | loadcoach/app.py:2360 | test_model_setup, test_shared_model_presets, test_shared_model_settings | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/models/{name:path}` | `POST /loadcoach/models/{name:path}` (JSON; needs manage-models) | loadcoach/app.py:2329 | test_app, test_front_tasks, test_inference_engines +7 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/schedules` | `POST /loadcoach/schedules` (JSON) | loadcoach/app.py:3282 | test_front_tasks, test_schedule_wake, test_schedules | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/schedules/{identifier}` | `POST /loadcoach/schedules/{identifier}` (JSON; needs manage-settings) | loadcoach/app.py:3317 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/schedules/{identifier}/dispatch` | `POST /loadcoach/schedules/{identifier}/dispatch` (JSON) | loadcoach/app.py:3338 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/schedules/{identifier}/edit` | `POST /loadcoach/schedules/{identifier}/edit` (JSON) | loadcoach/app.py:3299 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/send-log` | `POST /loadcoach/send-log` (JSON) | loadcoach/app.py:1478 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/settings/{program}` | `POST /loadcoach/settings/{program}` (JSON; needs manage-settings) | loadcoach/app.py:3025 | test_alerts, test_app, test_component_versions +20 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/settings/{program}/seen` | `POST /loadcoach/settings/{program}/seen` (JSON; needs follow-settings) | loadcoach/app.py:3097 | test_app, test_front_tasks, test_observability +1 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/stop-unlogged` | `POST /loadcoach/stop-unlogged` (JSON; needs stop) | loadcoach/app.py:1586 | test_app, test_console_browser | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/stop/{entry:int}` | `POST /loadcoach/stop/{entry:int}` (JSON) | loadcoach/app.py:1568 | test_app, test_default_node_inventory, test_reliability +2 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/tasks` | `POST /loadcoach/tasks` (JSON; needs benchmark) | loadcoach/tasks.py:167 | test_benchmarks, test_default_node_inventory, test_front_tasks +5 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/tasks/{number}/finish` | `POST /loadcoach/tasks/{number}/finish` (JSON) | loadcoach/tasks.py:395 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/tasks/{number}/interrupt` | `POST /loadcoach/tasks/{number}/interrupt` (JSON) | loadcoach/tasks.py:154 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/tasks/{number}/probe` | `POST /loadcoach/tasks/{number}/probe` (other) | loadcoach/tasks.py:230 | test_default_node_inventory, test_source_docs | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/unload` | `POST /loadcoach/unload` (JSON; needs unload) | loadcoach/app.py:1443 | test_app, test_cards, test_context +5 | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/unlock` | `POST /loadcoach/unlock` (JSON; needs break-lock) | loadcoach/app.py:1540 | test_app, test_cards | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/users/{name}/rename` | `POST /loadcoach/users/{name}/rename` (JSON; needs manage-users) | loadcoach/app.py:2740 | test_app, test_front_chat, test_reliability | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /loadcoach/video-conversions` | `POST /loadcoach/video-conversions` (JSON; needs manage-models) | loadcoach/app.py:2299 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `loadcoach POST /v1/batches/{number}/cancel` | `POST /v1/batches/{number}/cancel` (JSON; needs stop) | loadcoach/app.py:2854 | test_app, test_parity_characterisation | FastAPI router, same path (7) |  |  |  |

## Routes: plugin-worker

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `plugin-worker GET /adapter/v1/capabilities` | `GET /adapter/v1/capabilities` (JSON) | plugins/_runtime.py:294 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `plugin-worker GET /adapter/v1/health` | `GET /adapter/v1/health` (JSON) | plugins/_runtime.py:308 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `plugin-worker GET /adapter/v1/observations` | `GET /adapter/v1/observations` (JSON) | plugins/_runtime.py:336 | test_plugins | FastAPI router, same path (7) |  |  |  |
| `plugin-worker GET /adapter/v1/runs/{id}` | `GET /adapter/v1/runs/{id}` (JSON) | plugins/_runtime.py:327 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `plugin-worker GET /adapter/v1/settings` | `GET /adapter/v1/settings` (JSON) | plugins/_runtime.py:304 | test_plugin_runtime | FastAPI router, same path (7) |  |  |  |
| `plugin-worker GET /v1/models` | `GET /v1/models` (JSON) | plugins/_runtime.py:298 | fake_llama_server, test_api_guide, test_app +56 | FastAPI router, same path (7) |  |  |  |
| `plugin-worker POST /adapter/v1/control` | `POST /adapter/v1/control` (JSON) | plugins/_runtime.py:315 | test_plugin_runtime | FastAPI router, same path (7) |  |  |  |
| `plugin-worker POST /adapter/v1/observations` | `POST /adapter/v1/observations` (JSON) | plugins/_runtime.py:336 | test_plugins | FastAPI router, same path (7) |  |  |  |
| `plugin-worker POST /v1/chat/completions` | `POST /v1/chat/completions` (JSON, stream) | plugins/_runtime.py:360 | fake_llama_server, test_allowances, test_api_guide +68 | FastAPI router, same path (7) |  |  |  |
| `plugin-worker PUT /adapter/v1/settings` | `PUT /adapter/v1/settings` (JSON) | plugins/_runtime.py:304 | test_plugin_runtime | FastAPI router, same path (7) |  |  |  |

## Routes: spotter

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `spotter GET /spotter/alert-evidence` | `GET /spotter/alert-evidence` (JSON; needs manage-settings, mirror-users) | spotter/app.py:507 | test_alerts, test_turnstile, test_weightroom | FastAPI router, same path (7) |  |  |  |
| `spotter GET /spotter/history` | `GET /spotter/history` (JSON) | spotter/app.py:580 | test_observability, test_spotter | FastAPI router, same path (7) |  |  | Typed query (`spotter/api.py`), same answers |
| `spotter GET /spotter/now` | `GET /spotter/now` (JSON; needs power, restart-services) | spotter/app.py:559 | test_image_install_docker, test_observability, test_setting_disks +1 | FastAPI router, same path (7) |  |  |  |
| `spotter GET /spotter/services/{name}/journal` | `GET /spotter/services/{name}/journal` (other) | spotter/app.py:521 | test_spotter | FastAPI router, same path (7) |  |  |  |
| `spotter POST /spotter/files/prepare` | `POST /spotter/files/prepare` (JSON; needs manage-models) | spotter/app.py:725 | test_file_index, test_spotter | FastAPI router, same path (7) |  |  | Typed body; a non-text `place` was a 500, now the usual 400 |
| `spotter POST /spotter/power/{action}` | `POST /spotter/power/{action}` (JSON; needs power) | spotter/app.py:696 | test_spotter | FastAPI router, same path (7) |  |  |  |
| `spotter POST /spotter/services/{name}/{action}` | `POST /spotter/services/{name}/{action}` (JSON; needs restart-services) | spotter/app.py:604 | test_spotter | FastAPI router, same path (7) |  |  |  |
| `spotter PUT /spotter/files/{token}` | `PUT /spotter/files/{token}` (JSON) | spotter/app.py:779 | test_file_index, test_spotter | FastAPI router, same path (7) |  |  |  |

## Routes: toollocker

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `toollocker GET /remote-servers` | `GET /remote-servers` (other; needs superuser) | toollocker/door.py:574 | test_setting_remote_mcp | FastAPI router, same path (7) |  |  |  |
| `toollocker GET /web-search-credential` | `GET /web-search-credential` (JSON; needs superuser) | toollocker/door.py:391 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `toollocker POST /mcp` | `POST /mcp` (JSON; needs use-tools, web-research) | toollocker/door.py:417 | test_console_pages, test_docs_help, test_docs_tools +10 | FastAPI router, same path (7) |  |  |  |
| `toollocker POST /mcp/{toolset}` | `POST /mcp/{toolset}` (JSON; needs use-tools, web-research) | toollocker/door.py:417 | test_console_pages, test_docs_tools, test_response_mcp +3 | FastAPI router, same path (7) |  |  |  |
| `toollocker POST /remote-servers` | `POST /remote-servers` (other; needs superuser) | toollocker/door.py:574 | test_setting_remote_mcp | FastAPI router, same path (7) |  |  |  |
| `toollocker POST /web-search-credential` | `POST /web-search-credential` (JSON; needs superuser) | toollocker/door.py:391 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |

## Routes: turnstile

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `turnstile DELETE /loadcoach/groups/{name}` | `DELETE /loadcoach/groups/{name}` (JSON; needs manage-groups) | turnstile/accounts.py:568 | test_app, test_sso, test_tool_access | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /loadcoach/roles/{name}` | `DELETE /loadcoach/roles/{name}` (JSON; needs manage-models) | turnstile/roles.py:582 | test_batches, test_docs_help, test_model_parallel +10 | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /loadcoach/services/{name}` | `DELETE /loadcoach/services/{name}` (other; needs manage-hosted) | turnstile/app.py:4123 | test_classifiers, test_hosted_front, test_outside +3 | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /loadcoach/sessions/{identifier}` | `DELETE /loadcoach/sessions/{identifier}` (JSON) | turnstile/accounts.py:274 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /loadcoach/users/{name}` | `DELETE /loadcoach/users/{name}` (JSON; needs manage-users) | turnstile/accounts.py:485 | test_app, test_benchmarks, test_front_chat +11 | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /loadcoach/users/{name}/keys/{key_id}` | `DELETE /loadcoach/users/{name}/keys/{key_id}` (JSON) | turnstile/accounts.py:632 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /mirrorwall/assets/{identifier}` | `DELETE /mirrorwall/assets/{identifier}` (JSON, file) | mirrorwall/front.py:334 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /mirrorwall/comparisons` | `DELETE /mirrorwall/comparisons` (JSON) | mirrorwall/front.py:587 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /mirrorwall/graphs/{identifier}` | `DELETE /mirrorwall/graphs/{identifier}` (JSON; needs manage-workflows) | mirrorwall/front.py:803 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /mirrorwall/jobs/{identifier}` | `DELETE /mirrorwall/jobs/{identifier}` (JSON) | mirrorwall/front.py:575 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /mirrorwall/presets/{identifier}` | `DELETE /mirrorwall/presets/{identifier}` (JSON; needs manage-models) | mirrorwall/front.py:679 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /owg/assets/{identifier}` | `DELETE /owg/assets/{identifier}` (JSON) | turnstile/assets.py:250 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /owg/extraction-assets/{asset}` | `DELETE /owg/extraction-assets/{asset}` (other) | turnstile/extractions.py:289 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /owg/extraction-presets/{preset}` | `DELETE /owg/extraction-presets/{preset}` (JSON) | turnstile/extractions.py:352 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /owg/extractions/{job}` | `DELETE /owg/extractions/{job}` (JSON) | turnstile/extractions.py:311 | test_app_view, test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /owg/jobs/{identifier}` | `DELETE /owg/jobs/{identifier}` (JSON) | turnstile/media_jobs.py:266 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /owg/sso/apps/{name}` | `DELETE /owg/sso/apps/{name}` (JSON) | turnstile/sso_routes.py:341 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /owg/sso/sessions/{sid}` | `DELETE /owg/sso/sessions/{sid}` (JSON) | turnstile/sso_routes.py:432 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /soundroom/assets/{identifier}` | `DELETE /soundroom/assets/{identifier}` (JSON, file) | soundroom/front.py:353 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /soundroom/voices/{identifier}` | `DELETE /soundroom/voices/{identifier}` (JSON) | soundroom/front.py:529 | test_parity_characterisation, test_voice_gateway | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /turnstile/machines/{name}/model-api/{operation:path}` | `DELETE /turnstile/machines/{name}/model-api/{operation:path}` (JSON) | turnstile/app.py:3566 | test_benchmarks, test_file_model_helpers, test_model_install +2 | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /v1/audio/transcriptions/jobs/{identifier}` | `DELETE /v1/audio/transcriptions/jobs/{identifier}` (JSON) | soundroom/front.py:605 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /v1/files/{number}` | `DELETE /v1/files/{number}` (other) | turnstile/app.py:4116 | test_batches, test_hosted_front | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /v1/holds/{id}` | `DELETE /v1/holds/{id}` (JSON) | turnstile/api_contract.py | test_model_residency | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /v1/responses/{identifier}` | `DELETE /v1/responses/{identifier}` (JSON, stream) | turnstile/responses.py:790 | test_parity_characterisation, test_response_storage, test_suite_events | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /v1/videos/{identifier}` | `DELETE /v1/videos/{identifier}` (JSON) | mirrorwall/video_api.py:179 | test_parity_characterisation, test_qualification, test_video_api +1 | FastAPI router, same path (7) |  |  |  |
| `turnstile DELETE /v1/voices/{identifier}` | `DELETE /v1/voices/{identifier}` (JSON) | soundroom/front.py:662 | test_voices_api | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /.well-known/openid-configuration` | `GET /.well-known/openid-configuration` (JSON) | turnstile/sso_routes.py:120 | test_sso, test_sso_issuer | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/account-events` | `GET /loadcoach/account-events` (JSON) | turnstile/events.py:284 | test_account_settings, test_dashboard | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/account-notices` | `GET /loadcoach/account-notices` (JSON) | turnstile/accounts.py:288 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/alert-evidence` | `GET /loadcoach/alert-evidence` (JSON; needs manage-settings, mirror-users) | turnstile/roles.py:731 | test_alerts, test_turnstile, test_weightroom | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/allowances` | `GET /loadcoach/allowances` (other) | turnstile/allowances.py:228 | test_allowances | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/batches` | `GET /loadcoach/batches` (JSON) | turnstile/app.py:3125 | test_batches | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/event-choices` | `GET /loadcoach/event-choices` (JSON; needs see-log) | turnstile/events.py:131 | test_console_pages, test_deferred_pages | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/events` | `GET /loadcoach/events` (JSON; needs see-capture, see-log) | turnstile/events.py:60 | test_app, test_chat_restart, test_console_pages +10 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/events/{entry:int}` | `GET /loadcoach/events/{entry:int}` (JSON; needs see-capture, see-log) | turnstile/events.py:143 | test_app | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/groups` | `GET /loadcoach/groups` (JSON; needs manage-groups, manage-users) | turnstile/accounts.py:510 | test_app, test_tool_access | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/me` | `GET /loadcoach/me` (JSON) | turnstile/accounts.py:221 | test_account_settings, test_app, test_app_view +33 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/observation-metrics` | `GET /loadcoach/observation-metrics` (JSON; needs see-log) | turnstile/observations.py:90 | test_alert_guidance, test_alerts, test_turnstile | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/observations` | `GET /loadcoach/observations` (JSON; needs see-log) | turnstile/observations.py:17 | test_observability | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/pick` | `GET /loadcoach/pick` (JSON) | turnstile/roles.py:507 | test_model_residency, test_reliability, test_role_evidence +3 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/quality` | `GET /loadcoach/quality` (JSON; needs see-log) | turnstile/roles.py:720 | test_reliability | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/reliability` | `GET /loadcoach/reliability` (JSON; needs manage-models, see-log) | turnstile/roles.py:592 | test_outside, test_reliability | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/requests` | `GET /loadcoach/requests` (JSON; needs see-log) | turnstile/events.py:171 | test_console_pages, test_dashboard, test_deferred_pages +4 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/requests/counts` | `GET /loadcoach/requests/counts` (JSON; needs see-all) | turnstile/events.py:161 | test_status_workspace | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/requests/{entry:int}` | `GET /loadcoach/requests/{entry:int}` (JSON; needs see-capture, see-log, stop) | turnstile/events.py:198 | test_app, test_front_chat, test_log_front +7 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/requests/{entry:int}/feedback` | `GET /loadcoach/requests/{entry:int}/feedback` (JSON; needs rate-answers) | turnstile/roles.py:685 | test_reliability | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/roles` | `GET /loadcoach/roles` (JSON; needs manage-models) | turnstile/roles.py:527 | test_role_evidence, test_roles | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/services` | `GET /loadcoach/services` (other; needs manage-hosted) | turnstile/app.py:4123 | test_hosted_front, test_outside | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/services/{name}/models` | `GET /loadcoach/services/{name}/models` (other; needs manage-hosted) | turnstile/app.py:4123 | test_outside | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/sessions` | `GET /loadcoach/sessions` (JSON) | turnstile/accounts.py:274 | test_account_settings, test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/usage` | `GET /loadcoach/usage` (JSON; needs see-summaries) | turnstile/events.py:260 | test_dashboard, test_deferred_pages, test_turnstile_hardening +1 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/users` | `GET /loadcoach/users` (JSON; needs manage-users) | turnstile/accounts.py:333 | test_app, test_postgresql, test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /loadcoach/users/{name}` | `GET /loadcoach/users/{name}` (JSON; needs manage-settings, manage-users) | turnstile/accounts.py:337 | test_app, test_benchmarks, test_front_chat +11 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /mirrorwall/assets` | `GET /mirrorwall/assets` (JSON) | mirrorwall/front.py:304 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /mirrorwall/assets/{identifier}/content` | `GET /mirrorwall/assets/{identifier}/content` (JSON, file) | mirrorwall/front.py:334 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /mirrorwall/assets/{identifier}/thumbnail` | `GET /mirrorwall/assets/{identifier}/thumbnail` (JSON, file) | mirrorwall/front.py:334 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /mirrorwall/graph-runs/{identifier}` | `GET /mirrorwall/graph-runs/{identifier}` (JSON) | mirrorwall/front.py:1020 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /mirrorwall/graphs` | `GET /mirrorwall/graphs` (JSON; needs manage-workflows) | mirrorwall/front.py:736 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /mirrorwall/graphs/{identifier}` | `GET /mirrorwall/graphs/{identifier}` (JSON; needs manage-workflows) | mirrorwall/front.py:752 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /mirrorwall/jobs/{identifier}/lines` | `GET /mirrorwall/jobs/{identifier}/lines` (JSON) | mirrorwall/front.py:548 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /mirrorwall/preferences` | `GET /mirrorwall/preferences` (JSON) | mirrorwall/front.py:633 | test_mirrorwall | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /mirrorwall/presets/{identifier}` | `GET /mirrorwall/presets/{identifier}` (JSON) | mirrorwall/front.py:695 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /mirrorwall/state` | `GET /mirrorwall/state` (JSON; needs manage-models, unlogged) | mirrorwall/front.py:272 | test_two_machines | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /mirrorwall/workflows` | `GET /mirrorwall/workflows` (JSON; needs manage-models) | mirrorwall/front.py:671 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /oauth/jwks` | `GET /oauth/jwks` (JSON) | turnstile/sso_routes.py:127 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /oauth/userinfo` | `GET /oauth/userinfo` (JSON) | turnstile/sso_routes.py:152 | test_sso, test_sso_issuer | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/assets` | `GET /owg/assets` (JSON) | turnstile/assets.py:148 | test_video_api | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/assets/{identifier}` | `GET /owg/assets/{identifier}` (JSON) | turnstile/assets.py:250 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/assets/{identifier}/content` | `GET /owg/assets/{identifier}/content` (JSON, file) | turnstile/assets.py:267 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/extraction-assets/{asset}` | `GET /owg/extraction-assets/{asset}` (other) | turnstile/extractions.py:289 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/extraction-models` | `GET /owg/extraction-models` (JSON) | turnstile/extractions.py:262 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/extraction-presets` | `GET /owg/extraction-presets` (JSON) | turnstile/extractions.py:352 | test_extraction | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/extractions` | `GET /owg/extractions` (JSON) | turnstile/extractions.py:302 | test_extraction, test_extraction_browser, test_source_docs | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/extractions/{job}` | `GET /owg/extractions/{job}` (JSON) | turnstile/extractions.py:311 | test_app_view, test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/extractions/{job}/export` | `GET /owg/extractions/{job}/export` (file) | turnstile/extractions.py:337 | test_app_view | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/jobs` | `GET /owg/jobs` (JSON) | turnstile/media_jobs.py:344 | test_video_api | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/jobs/{identifier}` | `GET /owg/jobs/{identifier}` (JSON) | turnstile/media_jobs.py:266 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/jobs/{identifier}/events` | `GET /owg/jobs/{identifier}/events` (JSON, stream, file) | turnstile/media_jobs.py:301 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/sso/access/accounts/{name}` | `GET /owg/sso/access/accounts/{name}` (JSON; needs superuser) | turnstile/sso_routes.py:363 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/sso/access/groups/{name}` | `GET /owg/sso/access/groups/{name}` (JSON; needs manage-groups, superuser) | turnstile/sso_routes.py:386 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/sso/apps` | `GET /owg/sso/apps` (JSON) | turnstile/sso_routes.py:298 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/sso/apps/{name}` | `GET /owg/sso/apps/{name}` (JSON) | turnstile/sso_routes.py:305 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/sso/challenges/{challenge}` | `GET /owg/sso/challenges/{challenge}` (other) | turnstile/sso_routes.py:168 | test_sso, test_sso_issuer | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/sso/config` | `GET /owg/sso/config` (JSON) | turnstile/sso_routes.py:208 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/sso/my-apps` | `GET /owg/sso/my-apps` (JSON) | turnstile/sso_routes.py:353 | test_sso, test_sso_issuer | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /owg/sso/sessions` | `GET /owg/sso/sessions` (JSON) | turnstile/sso_routes.py:419 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /soundroom/assets/{identifier}/content` | `GET /soundroom/assets/{identifier}/content` (JSON, file) | soundroom/front.py:353 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /soundroom/preferences` | `GET /soundroom/preferences` (JSON) | soundroom/front.py:850 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /soundroom/state` | `GET /soundroom/state` (JSON; needs manage-models, unlogged) | soundroom/front.py:283 | test_two_machines | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /soundroom/voices` | `GET /soundroom/voices` (JSON) | soundroom/front.py:829 | test_voice_gateway | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /soundroom/voices/{identifier}/reference` | `GET /soundroom/voices/{identifier}/reference` (JSON) | soundroom/front.py:834 | test_voice_gateway | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/accounts` | `GET /turnstile/accounts` (JSON) | turnstile/app.py:1591 | test_turnstile, test_turnstile_tls, test_two_machines | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/artifacts/distributions` | `GET /turnstile/artifacts/distributions` (JSON; needs manage-models) | turnstile/app.py:2950 | test_audio_install_targets, test_image_install_docker, test_install_progress +2 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/artifacts/files` | `GET /turnstile/artifacts/files` (JSON; needs manage-models) | turnstile/app.py:2838 | test_deferred_pages, test_file_model_helpers, test_two_machines | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/artifacts/settings` | `GET /turnstile/artifacts/settings` (JSON; needs manage-settings) | turnstile/app.py:3315 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/artifacts/{suffix:path}` | `GET /turnstile/artifacts/{suffix:path}` (JSON; needs manage-models) | turnstile/app.py:2768 | test_audio_install_targets, test_deferred_pages, test_file_model_helpers +10 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/components` | `GET /turnstile/components` (JSON; needs manage-settings) | turnstile/app.py:3532 | test_components | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/docs/gaps` | `GET /turnstile/docs/gaps` (JSON; needs manage-settings) | turnstile/docs_help.py:108 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/docs/status` | `GET /turnstile/docs/status` (JSON; needs use-tools) | turnstile/docs_help.py:99 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/log-facts` | `GET /turnstile/log-facts` (JSON) | turnstile/app.py:1566 | test_turnstile_hardening | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machine-key` | `GET /turnstile/machine-key` (JSON; needs manage-settings) | turnstile/app.py:1495 | test_machine_key | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machines` | `GET /turnstile/machines` (JSON; needs manage-settings) | turnstile/app.py:3158 | test_benchmark_lanes, test_components, test_deferred_pages +7 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machines/{name}/cards` | `GET /turnstile/machines/{name}/cards` (JSON; needs manage-settings) | turnstile/app.py:3781 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machines/{name}/control/loadouts` | `GET /turnstile/machines/{name}/control/loadouts` (JSON) | turnstile/app.py:3922 | test_fit_browser, test_loadouts, test_node_loadouts | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machines/{name}/control/{action}` | `GET /turnstile/machines/{name}/control/{action}` (JSON) | turnstile/app.py:3922 | test_fit_browser, test_loadouts, test_node_lifecycle +2 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machines/{name}/databases/{operation:path}` | `GET /turnstile/machines/{name}/databases/{operation:path}` (JSON, stream; needs manage-settings) | turnstile/app.py:3797 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machines/{name}/download-credentials` | `GET /turnstile/machines/{name}/download-credentials` (JSON; needs manage-settings) | turnstile/app.py:3388 | test_setting_downloads | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machines/{name}/engines` | `GET /turnstile/machines/{name}/engines` (JSON; needs manage-models, manage-settings) | turnstile/app.py:3517 | test_deferred_pages, test_image_inventory, test_inference_engines | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machines/{name}/machine-key` | `GET /turnstile/machines/{name}/machine-key` (JSON; needs manage-settings) | turnstile/app.py:1495 | test_machine_key | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machines/{name}/model-api/{operation:path}` | `GET /turnstile/machines/{name}/model-api/{operation:path}` (JSON) | turnstile/app.py:3566 | test_benchmarks, test_file_model_helpers, test_model_install +2 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machines/{name}/probe-environment` | `GET /turnstile/machines/{name}/probe-environment` (JSON; needs benchmark, manage-models) | turnstile/app.py:3904 | test_benchmarks | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/machines/{name}/settings` | `GET /turnstile/machines/{name}/settings` (JSON; needs manage-settings) | turnstile/app.py:3425 | test_host_settings, test_integrated_gpus, test_setting_retention +2 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/models` | `GET /turnstile/models` (JSON; needs manage-models) | turnstile/app.py:3198 | test_deferred_pages, test_file_model_helpers, test_image_inventory +2 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/models/files` | `GET /turnstile/models/files` (JSON; needs manage-models) | turnstile/app.py:2376 | test_deferred_pages, test_deferred_pages_browser | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/models/upscalers` | `GET /turnstile/models/upscalers` (JSON; needs manage-models, manage-workflows) | turnstile/app.py:2385 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/notification-feed` | `GET /turnstile/notification-feed` (JSON; needs manage-settings, mirror-users) | turnstile/accounts.py:293 | test_setting_notifications | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/pick` | `GET /turnstile/pick` (JSON) | turnstile/app.py:1598 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/ready` | `GET /turnstile/ready` (JSON) | turnstile/app.py:1623 | test_turnstile, test_voice_gateway, test_voice_latency +3 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/settings/history` | `GET /turnstile/settings/history` (JSON; needs manage-settings) | turnstile/events.py:113 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /turnstile/telemetry/{fingerprint}/history` | `GET /turnstile/telemetry/{fingerprint}/history` (JSON; needs see-log) | turnstile/app.py:3950 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/audio/transcriptions/jobs` | `GET /v1/audio/transcriptions/jobs` (JSON) | soundroom/front.py:588 | test_transcription_jobs | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/audio/transcriptions/jobs/{identifier}` | `GET /v1/audio/transcriptions/jobs/{identifier}` (JSON) | soundroom/front.py:605 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/audio/transcriptions/jobs/{identifier}/content` | `GET /v1/audio/transcriptions/jobs/{identifier}/content` (JSON) | soundroom/front.py:605 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/batches` | `GET /v1/batches` (JSON) | turnstile/app.py:3125 | test_batches, test_batches_browser, test_console_pages +5 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/batches/{number}` | `GET /v1/batches/{number}` (other) | turnstile/app.py:3119 | test_app, test_batches, test_hosted_front +2 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/files` | `GET /v1/files` (other) | turnstile/app.py:4116 | test_batches, test_deferred_pages, test_file_index +10 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/files/{number}` | `GET /v1/files/{number}` (other) | turnstile/app.py:4116 | test_batches, test_hosted_front | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/files/{number}/content` | `GET /v1/files/{number}/content` (other) | turnstile/app.py:4116 | test_batches | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/holds` | `GET /v1/holds` (JSON) | turnstile/api_contract.py | test_model_residency, test_realtime | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/holds/{id}` | `GET /v1/holds/{id}` (JSON) | turnstile/api_contract.py | test_model_residency | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/openapi.json` | `GET /v1/openapi.json` (JSON) | turnstile/app.py:2114 | test_api_guide | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/responses` | `GET /v1/responses` (JSON) | turnstile/responses.py:878 | test_api_guide, test_docs_help, test_docs_tools +10 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/responses/{identifier}` | `GET /v1/responses/{identifier}` (JSON, stream) | turnstile/responses.py:790 | test_parity_characterisation, test_response_storage, test_suite_events | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/responses/{identifier}/input_items` | `GET /v1/responses/{identifier}/input_items` (JSON, stream) | turnstile/responses.py:790 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/videos` | `GET /v1/videos` (JSON) | mirrorwall/video_api.py:144 | test_qualification, test_video_api | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/videos/{identifier}` | `GET /v1/videos/{identifier}` (JSON) | mirrorwall/video_api.py:179 | test_parity_characterisation, test_qualification, test_video_api +1 | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/videos/{identifier}/content` | `GET /v1/videos/{identifier}/content` (other) | mirrorwall/video_api.py:203 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/voices` | `GET /v1/voices` (JSON) | soundroom/front.py:643 | test_voices_api | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/voices/{identifier}` | `GET /v1/voices/{identifier}` (JSON) | soundroom/front.py:662 | test_voices_api | FastAPI router, same path (7) |  |  |  |
| `turnstile GET /v1/workflows` | `GET /v1/workflows` (JSON) | turnstile/api_contract.py | test_api_guide, test_evaluation_studio, test_image_workflow_run +2 | FastAPI router, same path (7) |  |  |  |
| `turnstile PATCH /loadcoach/groups/{name}` | `PATCH /loadcoach/groups/{name}` (JSON; needs manage-groups) | turnstile/accounts.py:532 | test_app, test_sso, test_tool_access | FastAPI router, same path (7) |  |  |  |
| `turnstile PATCH /owg/extractions/{job}/review` | `PATCH /owg/extractions/{job}/review` (JSON) | turnstile/extractions.py:323 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/allowances` | `POST /loadcoach/allowances` (other) | turnstile/allowances.py:228 | test_allowances | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/groups/{name}` | `POST /loadcoach/groups/{name}` (JSON; needs manage-groups) | turnstile/accounts.py:532 | test_app, test_sso, test_tool_access | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/groups/{name}/members` | `POST /loadcoach/groups/{name}/members` (JSON; needs manage-users) | turnstile/accounts.py:584 | test_app | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/me` | `POST /loadcoach/me` (JSON; needs manage-settings) | turnstile/accounts.py:259 | test_account_settings, test_app, test_app_view +33 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/reliability` | `POST /loadcoach/reliability` (JSON; needs manage-models) | turnstile/roles.py:629 | test_outside, test_reliability | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/requests/{entry:int}/feedback` | `POST /loadcoach/requests/{entry:int}/feedback` (JSON; needs rate-answers) | turnstile/roles.py:685 | test_reliability | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/role-evidence` | `POST /loadcoach/role-evidence` (JSON; needs manage-models) | turnstile/roles.py:538 | test_role_evidence | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/roles/{name}` | `POST /loadcoach/roles/{name}` (JSON; needs manage-models) | turnstile/roles.py:559 | test_batches, test_docs_help, test_model_parallel +10 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/services/{name}` | `POST /loadcoach/services/{name}` (other; needs manage-hosted) | turnstile/app.py:4123 | test_classifiers, test_hosted_front, test_outside +3 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/services/{name}/key` | `POST /loadcoach/services/{name}/key` (other; needs manage-hosted) | turnstile/app.py:4123 | test_outside, test_source_docs | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/sessions/end-others` | `POST /loadcoach/sessions/end-others` (JSON) | turnstile/accounts.py:274 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/sign-in` | `POST /loadcoach/sign-in` (JSON; needs sign-in) | turnstile/accounts.py:152 | test_app, test_app_view, test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/sign-out` | `POST /loadcoach/sign-out` (JSON) | turnstile/accounts.py:209 | test_app, test_sso, test_voice_phone_registration | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/users` | `POST /loadcoach/users` (JSON; needs manage-users) | turnstile/accounts.py:362 | test_app, test_postgresql, test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/users/{name}` | `POST /loadcoach/users/{name}` (JSON; needs manage-users) | turnstile/accounts.py:386 | test_app, test_benchmarks, test_front_chat +11 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/users/{name}/keys` | `POST /loadcoach/users/{name}/keys` (JSON) | turnstile/accounts.py:614 | test_app | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /loadcoach/users/{name}/rename` | `POST /loadcoach/users/{name}/rename` (JSON; needs manage-users) | turnstile/accounts.py:448 | test_app, test_front_chat, test_reliability | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /mirrorwall/assets` | `POST /mirrorwall/assets` (JSON; needs unlogged) | mirrorwall/front.py:317 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /mirrorwall/graph-runs/{identifier}/stop` | `POST /mirrorwall/graph-runs/{identifier}/stop` (JSON) | mirrorwall/front.py:1027 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /mirrorwall/graphs` | `POST /mirrorwall/graphs` (JSON; needs manage-workflows) | mirrorwall/front.py:766 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /mirrorwall/graphs/{identifier}/publish` | `POST /mirrorwall/graphs/{identifier}/publish` (JSON; needs manage-workflows) | mirrorwall/front.py:780 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /mirrorwall/graphs/{identifier}/run` | `POST /mirrorwall/graphs/{identifier}/run` (JSON; needs manage-workflows) | mirrorwall/front.py:942 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /mirrorwall/jobs` | `POST /mirrorwall/jobs` (JSON) | mirrorwall/front.py:469 | test_image_job_order | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /mirrorwall/jobs/{identifier}` | `POST /mirrorwall/jobs/{identifier}` (JSON) | mirrorwall/front.py:597 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /mirrorwall/preferences` | `POST /mirrorwall/preferences` (JSON) | mirrorwall/front.py:633 | test_mirrorwall | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /mirrorwall/presets` | `POST /mirrorwall/presets` (JSON; needs manage-models) | mirrorwall/front.py:646 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /oauth/revoke` | `POST /oauth/revoke` (other) | turnstile/sso_routes.py:142 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /oauth/token` | `POST /oauth/token` (JSON) | turnstile/sso_routes.py:133 | test_sso, test_sso_issuer | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /oauth/userinfo` | `POST /oauth/userinfo` (JSON) | turnstile/sso_routes.py:152 | test_sso, test_sso_issuer | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/account/password` | `POST /owg/account/password` (JSON) | turnstile/sso_routes.py:463 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/account/second-step` | `POST /owg/account/second-step` (JSON) | turnstile/sso_routes.py:486 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/assets` | `POST /owg/assets` (JSON) | turnstile/assets.py:206 | test_video_api | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/classifier-tools/classify` | `POST /owg/classifier-tools/classify` (JSON) | turnstile/classifier.py:15 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/extraction-assets` | `POST /owg/extraction-assets` (JSON) | turnstile/extractions.py:266 | test_extraction, test_source_docs | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/extraction-presets` | `POST /owg/extraction-presets` (JSON) | turnstile/extractions.py:352 | test_extraction | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/extraction-tools/{tool}` | `POST /owg/extraction-tools/{tool}` (JSON) | turnstile/extractions.py:368 | test_extraction | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/extractions` | `POST /owg/extractions` (JSON) | turnstile/extractions.py:302 | test_extraction, test_extraction_browser, test_source_docs | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/extractions/{job}/cancel` | `POST /owg/extractions/{job}/cancel` (JSON) | turnstile/extractions.py:319 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/jobs/{identifier}/cancel` | `POST /owg/jobs/{identifier}/cancel` (JSON) | turnstile/media_jobs.py:284 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/access/accounts/{name}` | `POST /owg/sso/access/accounts/{name}` (JSON; needs superuser) | turnstile/sso_routes.py:363 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/access/groups/{name}` | `POST /owg/sso/access/groups/{name}` (JSON; needs manage-groups, superuser) | turnstile/sso_routes.py:386 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/adopt` | `POST /owg/sso/adopt` (other) | turnstile/sso_routes.py:252 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/apps/{name}` | `POST /owg/sso/apps/{name}` (JSON) | turnstile/sso_routes.py:313 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/apps/{name}/secret` | `POST /owg/sso/apps/{name}/secret` (JSON) | turnstile/sso_routes.py:329 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/authorize` | `POST /owg/sso/authorize` (other) | turnstile/sso_routes.py:225 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/challenges/{challenge}/cancel` | `POST /owg/sso/challenges/{challenge}/cancel` (other) | turnstile/sso_routes.py:200 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/challenges/{challenge}/sign-in` | `POST /owg/sso/challenges/{challenge}/sign-in` (JSON; needs sign-in-page) | turnstile/sso_routes.py:174 | test_sso, test_sso_issuer | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/consent` | `POST /owg/sso/consent` (other) | turnstile/sso_routes.py:239 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/console` | `POST /owg/sso/console` (other) | turnstile/sso_routes.py:256 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/console/client` | `POST /owg/sso/console/client` (other) | turnstile/sso_routes.py:264 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/console/redeem` | `POST /owg/sso/console/redeem` (other) | turnstile/sso_routes.py:260 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/end-session` | `POST /owg/sso/end-session` (other) | turnstile/sso_routes.py:244 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /owg/sso/resume` | `POST /owg/sso/resume` (other) | turnstile/sso_routes.py:235 | test_sso | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /soundroom/assets` | `POST /soundroom/assets` (JSON; needs unlogged) | soundroom/front.py:333 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /soundroom/assets/{identifier}` | `POST /soundroom/assets/{identifier}` (JSON, file) | soundroom/front.py:353 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /soundroom/jobs` | `POST /soundroom/jobs` (JSON) | soundroom/front.py:429 | test_platform_services | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /soundroom/jobs/{identifier}` | `POST /soundroom/jobs/{identifier}` (JSON) | soundroom/front.py:510 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /soundroom/lyrics` | `POST /soundroom/lyrics` (JSON) | soundroom/front.py:901 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /soundroom/preferences` | `POST /soundroom/preferences` (JSON) | soundroom/front.py:850 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /soundroom/transcribe` | `POST /soundroom/transcribe` (JSON) | soundroom/front.py:857 | test_audio_translations | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /soundroom/voices` | `POST /soundroom/voices` (JSON) | soundroom/front.py:529 | test_voice_gateway | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /soundroom/voices/{identifier}/share` | `POST /soundroom/voices/{identifier}/share` (JSON) | soundroom/front.py:842 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/artifacts/arrange` | `POST /turnstile/artifacts/arrange` (JSON; needs manage-models) | turnstile/app.py:2998 | test_source_docs | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/artifacts/distribute` | `POST /turnstile/artifacts/distribute` (JSON; needs manage-models) | turnstile/app.py:2919 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/artifacts/distributions/clear` | `POST /turnstile/artifacts/distributions/clear` (JSON; needs manage-models) | turnstile/app.py:2976 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/artifacts/settings` | `POST /turnstile/artifacts/settings` (JSON; needs manage-settings) | turnstile/app.py:3315 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/artifacts/{suffix:path}` | `POST /turnstile/artifacts/{suffix:path}` (JSON; needs manage-models) | turnstile/app.py:2768 | test_audio_install_targets, test_deferred_pages, test_file_model_helpers +10 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/docs/gaps` | `POST /turnstile/docs/gaps` (JSON; needs manage-settings) | turnstile/docs_help.py:108 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/log` | `POST /turnstile/log` (JSON) | turnstile/app.py:1552 | test_alert_guidance, test_two_machines | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/log/prune` | `POST /turnstile/log/prune` (JSON; needs manage-settings) | turnstile/app.py:1576 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machine-key` | `POST /turnstile/machine-key` (JSON; needs manage-settings) | turnstile/app.py:1495 | test_machine_key | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machines/{name}/cards` | `POST /turnstile/machines/{name}/cards` (JSON; needs manage-settings) | turnstile/app.py:3781 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machines/{name}/control/loadouts` | `POST /turnstile/machines/{name}/control/loadouts` (JSON) | turnstile/app.py:3922 | test_fit_browser, test_loadouts, test_node_loadouts | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machines/{name}/control/{action}` | `POST /turnstile/machines/{name}/control/{action}` (JSON) | turnstile/app.py:3922 | test_fit_browser, test_loadouts, test_node_lifecycle +2 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machines/{name}/databases/{operation:path}` | `POST /turnstile/machines/{name}/databases/{operation:path}` (JSON, stream; needs manage-settings) | turnstile/app.py:3797 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machines/{name}/download-credentials` | `POST /turnstile/machines/{name}/download-credentials` (JSON; needs manage-settings) | turnstile/app.py:3388 | test_setting_downloads | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machines/{name}/lifecycle` | `POST /turnstile/machines/{name}/lifecycle` (JSON; needs manage-settings) | turnstile/app.py:3174 | test_node_lifecycle | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machines/{name}/machine-key` | `POST /turnstile/machines/{name}/machine-key` (JSON; needs manage-settings) | turnstile/app.py:1495 | test_machine_key | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machines/{name}/model-api/{operation:path}` | `POST /turnstile/machines/{name}/model-api/{operation:path}` (JSON) | turnstile/app.py:3566 | test_benchmarks, test_file_model_helpers, test_model_install +2 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machines/{name}/model-lock` | `POST /turnstile/machines/{name}/model-lock` (JSON) | turnstile/app.py:3890 | test_two_machines | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machines/{name}/settings/{program}` | `POST /turnstile/machines/{name}/settings/{program}` (JSON; needs manage-settings) | turnstile/app.py:3425 | test_setting_downloads, test_setting_retention, test_setting_wake | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/machines/{name}/wake` | `POST /turnstile/machines/{name}/wake` (JSON; needs front-wake, superuser) | turnstile/app.py:3137 | test_node_lifecycle, test_setting_requests, test_setting_wake +1 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/models/configure` | `POST /turnstile/models/configure` (JSON; needs manage-models) | turnstile/app.py:3716 | test_shared_model_settings | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/models/image-check` | `POST /turnstile/models/image-check` (JSON; needs manage-models) | turnstile/app.py:2414 | test_image_library_check | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/models/install` | `POST /turnstile/models/install` (JSON; needs manage-models) | turnstile/app.py:2581 | test_file_model_helpers, test_install_progress, test_model_install +4 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/models/install/{number}/retry` | `POST /turnstile/models/install/{number}/retry` (other; needs manage-models) | turnstile/app.py:2639 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/models/location` | `POST /turnstile/models/location` (JSON; needs manage-models) | turnstile/app.py:3235 | test_two_machines | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/models/rename` | `POST /turnstile/models/rename` (JSON; needs manage-models) | turnstile/app.py:3255 | test_image_inventory, test_shared_model_settings | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/power` | `POST /turnstile/power` (JSON) | turnstile/app.py:1608 | test_turnstile | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /turnstile/tool-app-assertion` | `POST /turnstile/tool-app-assertion` (JSON) | turnstile/app.py:2084 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/audio/transcriptions/jobs` | `POST /v1/audio/transcriptions/jobs` (JSON) | soundroom/front.py:588 | test_transcription_jobs | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/audio/transcriptions/jobs/{identifier}/cancel` | `POST /v1/audio/transcriptions/jobs/{identifier}/cancel` (JSON) | soundroom/front.py:605 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/audio/translations` | `POST /v1/audio/translations` (JSON) | turnstile/api_contract.py | test_audio_translations | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/batches` | `POST /v1/batches` (other) | turnstile/app.py:3115 | test_batches, test_batches_browser, test_console_pages +5 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/batches/{number}/cancel` | `POST /v1/batches/{number}/cancel` (other) | turnstile/app.py:3119 | test_app, test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/chat/completions` | `POST /v1/chat/completions` (JSON, stream) | turnstile/docs_help.py:127 | fake_llama_server, test_allowances, test_api_guide +68 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/classifier` | `POST /v1/classifier` (JSON) | turnstile/api_contract.py | test_classifiers | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/completions` | `POST /v1/completions` (JSON) | turnstile/api_contract.py | test_model_tools, test_strata_integration | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/embeddings` | `POST /v1/embeddings` (JSON) | turnstile/api_contract.py | fake_llama_server, test_api_guide, test_batches +8 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/files` | `POST /v1/files` (other) | turnstile/app.py:4116 | test_batches, test_deferred_pages, test_file_index +10 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/holds` | `POST /v1/holds` (JSON) | turnstile/api_contract.py | test_model_residency, test_realtime | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/holds/{id}` | `POST /v1/holds/{id}` (JSON) | turnstile/api_contract.py | test_model_residency | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/realtime/sessions` | `POST /v1/realtime/sessions` (JSON; needs unlogged) | turnstile/realtime.py:467 | test_realtime | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/rerank` | `POST /v1/rerank` (JSON) | turnstile/api_contract.py | test_api_guide, test_rerank | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/responses` | `POST /v1/responses` (JSON) | turnstile/responses.py:620 | test_api_guide, test_docs_help, test_docs_tools +10 | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/responses/{identifier}/cancel` | `POST /v1/responses/{identifier}/cancel` (JSON) | turnstile/responses.py:848 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/systemone` | `POST /v1/systemone` (JSON) | turnstile/api_contract.py | fake_llama_server, test_classifier_benchmarks, test_classifiers | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/videos` | `POST /v1/videos` (JSON) | mirrorwall/video_api.py:136 | test_qualification, test_video_api | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/videos/{identifier}/cancel` | `POST /v1/videos/{identifier}/cancel` (other) | mirrorwall/video_api.py:253 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/videos/{identifier}/poster` | `POST /v1/videos/{identifier}/poster` (JSON) | mirrorwall/video_api.py:234 | test_parity_characterisation | FastAPI router, same path (7) |  |  |  |
| `turnstile POST /v1/voices` | `POST /v1/voices` (JSON) | soundroom/front.py:643 | test_voices_api | FastAPI router, same path (7) |  |  |  |
| `turnstile WS /v1/realtime` | `WS /v1/realtime` (websocket) | turnstile/realtime.py:554 | test_realtime | FastAPI router, same path (7) |  |  |  |

## Routes: voice

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `voice DELETE /voice/sessions/{sid}` | `DELETE /voice/sessions/{sid}` (JSON) | voice/service.py:527 | test_voice | FastAPI router, same path (7) |  |  |  |
| `voice GET /voice/options` | `GET /voice/options` (JSON) | voice/service.py:408 | test_turnstile, test_voice, test_voice_gateway +1 | FastAPI router, same path (7) |  |  |  |
| `voice GET /voice/prompts` | `GET /voice/prompts` (JSON) | voice/service.py:317 | test_observability, test_voice_admin, test_voice_echo +1 | FastAPI router, same path (7) |  |  |  |
| `voice GET /voice/ready` | `GET /voice/ready` (JSON) | voice/service.py:376 | test_voice, test_voice_admin, test_voice_status_v2 | FastAPI router, same path (7) |  |  |  |
| `voice POST /voice/preview` | `POST /voice/preview` (JSON) | voice/service.py:349 | test_voice_admin | FastAPI router, same path (7) |  |  |  |
| `voice POST /voice/prompts` | `POST /voice/prompts` (JSON) | voice/service.py:317 | test_observability, test_voice_admin, test_voice_echo +1 | FastAPI router, same path (7) |  |  |  |
| `voice POST /voice/sessions` | `POST /voice/sessions` (JSON) | voice/service.py:430 | test_parity_jobs, test_voice, test_voice_gateway +5 | FastAPI router, same path (7) |  |  |  |
| `voice WS /voice/stream` | `WS /voice/stream` (websocket) | voice/service.py:714 | test_voice, test_voice_gateway, test_voice_telephone | FastAPI router, same path (7) |  |  |  |

## Routes: voice-gateway

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `voice-gateway GET /admin/{action}` | `GET /admin/{action}` (JSON) | voice/gateway.py:1080 | test_voice_admin, test_voice_phone_access, test_voice_status_page +4 | FastAPI router, same path (7) |  |  |  |
| `voice-gateway GET /browser/config` | `GET /browser/config` (JSON) | voice/gateway.py:921 | test_voice_admin, test_voice_browser, test_voice_gateway +3 | FastAPI router, same path (7) |  |  |  |
| `voice-gateway HEAD /twilio/voice` | `HEAD /twilio/voice` (other) | voice/gateway.py:237 | test_voice_telephone_routes, test_voice_telephone_setup | FastAPI router, same path (7) |  |  |  |
| `voice-gateway HEAD /voice/inbound` | `HEAD /voice/inbound` (other) | voice/gateway.py:237 | test_twilio_api, test_voice, test_voice_gateway +5 | FastAPI router, same path (7) |  |  |  |
| `voice-gateway POST /admin/calls/{call_id}/end` | `POST /admin/calls/{call_id}/end` (JSON) | voice/gateway.py:1080 | test_voice_status_page, test_voice_status_v2 | FastAPI router, same path (7) |  |  |  |
| `voice-gateway POST /admin/{action}` | `POST /admin/{action}` (JSON) | voice/gateway.py:1080 | test_voice_admin, test_voice_phone_access, test_voice_status_page +4 | FastAPI router, same path (7) |  |  |  |
| `voice-gateway POST /browser/sessions` | `POST /browser/sessions` (JSON) | voice/gateway.py:170 | test_voice_admin, test_voice_gateway, test_voice_status_v2 +1 | FastAPI router, same path (7) |  |  |  |
| `voice-gateway POST /twilio/voice` | `POST /twilio/voice` (other) | voice/gateway.py:237 | test_voice_telephone_routes, test_voice_telephone_setup | FastAPI router, same path (7) |  |  |  |
| `voice-gateway POST /voice/inbound` | `POST /voice/inbound` (other) | voice/gateway.py:237 | test_twilio_api, test_voice, test_voice_gateway +5 | FastAPI router, same path (7) |  |  |  |
| `voice-gateway WS /browser/sessions/{sid}/stream` | `WS /browser/sessions/{sid}/stream` (websocket) | voice/gateway.py:825 | test_host_settings, test_voice_admin, test_voice_gateway | FastAPI router, same path (7) |  |  |  |
| `voice-gateway WS /desktop/stream` | `WS /desktop/stream` (websocket) | voice/gateway.py:841 | test_voice_desktop, test_voice_gateway, test_voice_latency +1 | FastAPI router, same path (7) |  |  |  |
| `voice-gateway WS /twilio/media` | `WS /twilio/media` (websocket) | voice/gateway.py:866 | test_voice_telephone_routes, test_voice_telephone_setup | FastAPI router, same path (7) |  |  |  |
| `voice-gateway WS /voice/stream` | `WS /voice/stream` (websocket) | voice/gateway.py:866 | test_voice, test_voice_gateway, test_voice_telephone | FastAPI router, same path (7) |  |  |  |

## Routes: weightroom

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `weightroom DELETE /api/v1/chat/{ref}` | `DELETE /api/v1/chat/{ref}` (JSON) | weightroom/app.py:5444 | test_chat_controls, test_classifier_browser, test_classifiers +3 | console API on FastAPI (7) |  |  |  |
| `weightroom DELETE /chat/extraction/api/{path:path}` | `DELETE /chat/extraction/api/{path:path}` (JSON) | weightroom/extraction_views.py:28 | test_qa_followthrough | console API on FastAPI (7) |  |  |  |
| `weightroom DELETE /loadcoach/collections/{collection}` | `DELETE /loadcoach/collections/{collection}` (JSON) | weightroom/knowledge.py:374 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom DELETE /loadcoach/collections/{collection}/documents/{document}` | `DELETE /loadcoach/collections/{collection}/documents/{document}` (JSON, file) | weightroom/knowledge.py:390 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom DELETE /loadcoach/conversations/{ref}` | `DELETE /loadcoach/conversations/{ref}` (JSON) | weightroom/conversations.py:547 | test_app, test_chat_restart, test_front_chat +4 | console API on FastAPI (7) |  |  |  |
| `weightroom DELETE /loadcoach/workflows/{workflow}` | `DELETE /loadcoach/workflows/{workflow}` (JSON) | weightroom/workflows.py:423 | test_workflows | console API on FastAPI (7) |  |  |  |
| `weightroom DELETE /mirrorwall-api/{action:path}` | `DELETE /mirrorwall-api/{action:path}` (other; needs unlogged) | mirrorwall/ui.py:144 | test_generation_canvas, test_image_compare, test_image_studio +8 | console API on FastAPI (7) |  |  |  |
| `weightroom DELETE /soundroom-api/{action:path}` | `DELETE /soundroom-api/{action:path}` (JSON; needs unlogged) | soundroom/ui.py:96 | test_account_settings, test_audio_translations, test_audio_translations_browser +4 | console API on FastAPI (7) |  |  |  |
| `weightroom DELETE /video-api/{action:path}` | `DELETE /video-api/{action:path}` (JSON; needs unlogged) | mirrorwall/ui.py:88 | test_video_pages | console API on FastAPI (7) |  |  |  |
| `weightroom GET /` | `GET /` (redirect) | weightroom/app.py:1516 | api_shapes, benchmark_clients, chat_clients +352 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /.well-known/openid-configuration` | `GET /.well-known/openid-configuration` (JSON) | weightroom/sso_views.py:283 | test_sso, test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom GET /account` | `GET /account` (page; needs front-phone) | weightroom/app.py:1842 | test_account_designs, test_account_settings, test_console_browser +26 | React page (11) |  |  |  |
| `weightroom GET /account/appearance` | `GET /account/appearance` (page) | weightroom/app.py:1894 | test_account_settings, test_console_browser, test_console_pages +9 | React page (11) |  |  |  |
| `weightroom GET /account/audio` | `GET /account/audio` (page) | soundroom/ui.py:25 | test_account_settings, test_console_pages, test_platform_services +2 | React page (11) |  |  |  |
| `weightroom GET /account/keys` | `GET /account/keys` (page; needs manage-models, manage-settings) | weightroom/account_views.py:63 | test_account_settings, test_console_browser, test_console_pages +5 | React page (11) |  |  |  |
| `weightroom GET /account/logs` | `GET /account/logs` (fragment, page) | weightroom/app.py:1900 | test_account_settings, test_console_pages, test_dashboard +4 | React page (11) |  |  |  |
| `weightroom GET /account/notices` | `GET /account/notices` (JSON) | weightroom/account_views.py:147 | test_account_settings, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /account/preferences.json` | `GET /account/preferences.json` (JSON, file) | weightroom/account_views.py:164 | test_account_settings | console API on FastAPI (7) |  |  |  |
| `weightroom GET /account/privacy` | `GET /account/privacy` (page; needs manage-models, manage-settings) | weightroom/account_views.py:63 | test_account_settings, test_console_pages, test_rebrand +2 | React page (11) |  |  |  |
| `weightroom GET /account/workspace` | `GET /account/workspace` (page; needs manage-models, manage-settings) | weightroom/account_views.py:63 | test_account_settings, test_console_pages, test_mirrorwall +1 | React page (11) |  |  |  |
| `weightroom GET /alerts` | `GET /alerts` (page) | weightroom/app.py:6708 | test_alert_desk, test_alert_guidance, test_alerts +6 | React page (11) |  |  |  |
| `weightroom GET /allowances` | `GET /allowances` (page) | weightroom/app.py:6708 | test_allowances, test_console_pages, test_setting_spending +1 | React page (11) |  |  |  |
| `weightroom GET /api/v1/alerts` | `GET /api/v1/alerts` (JSON, stream, file; needs manage-settings) | weightroom/app.py:7165 | test_alert_desk, test_alert_guidance, test_alerts | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/allowances` | `GET /api/v1/allowances` (JSON; needs manage-settings, restart-services) | weightroom/app.py:5517 | test_allowances, test_setting_spending | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/apps` | `GET /api/v1/apps` (JSON; needs manage-settings) | weightroom/app.py:1609 | test_suite_apps | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/audio-models` | `GET /api/v1/audio-models` (JSON; needs manage-models) | soundroom/ui.py:83 | test_audio_models_browser, test_platform_services, test_soundroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/backups` | `GET /api/v1/backups` (JSON; needs manage-settings) | weightroom/app.py:3533 | test_alerts, test_schedules, test_source_docs +1 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/backups/{backup_id}` | `GET /api/v1/backups/{backup_id}` (JSON; needs manage-settings) | weightroom/app.py:3654 | test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/batches` | `GET /api/v1/batches` (JSON, file) | weightroom/app.py:3198 | test_batches_browser, test_console_pages, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/benchmarks/run/{number}` | `GET /api/v1/benchmarks/run/{number}` (JSON) | weightroom/app.py:2330 | test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/benchmarks/{section}` | `GET /api/v1/benchmarks/{section}` (JSON; needs stop) | weightroom/app.py:2295 | test_benchmark_browser, test_benchmark_lanes, test_benchmark_manage_browser +14 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/chat` | `GET /api/v1/chat` (JSON, file; needs unlogged) | weightroom/app.py:5412 | test_account_settings, test_chat_controls, test_plugin_front +5 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/chat/classifier/{action}` | `GET /api/v1/chat/classifier/{action}` (JSON; needs manage-models) | weightroom/classifier_views.py:42 | test_classifier_browser, test_classifiers, test_qa_followthrough | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/chat/tools` | `GET /api/v1/chat/tools` (JSON) | weightroom/app.py:5135 | test_tool_chat_browser | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/chat/tools/{operation:path}` | `GET /api/v1/chat/tools/{operation:path}` (JSON) | weightroom/app.py:5151 | test_tool_chat_browser | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/chat/{ref}` | `GET /api/v1/chat/{ref}` (JSON) | weightroom/app.py:5444 | test_chat_controls, test_classifier_browser, test_classifiers +3 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/chat/{ref}/stream` | `GET /api/v1/chat/{ref}/stream` (stream) | weightroom/app.py:5461 | test_chat_controls, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/civitai` | `GET /api/v1/civitai` (JSON; needs manage-models, manage-settings) | mirrorwall/ui.py:279 | test_platform_services | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/cloud-apis` | `GET /api/v1/cloud-apis` (JSON; needs manage-hosted) | weightroom/app.py:3273 | test_bookmarkable_views, test_cloud_apis_browser, test_console_browser +1 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/cloud-apis/{name}/models` | `GET /api/v1/cloud-apis/{name}/models` (JSON; needs manage-hosted) | weightroom/app.py:3307 | test_outside_page | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/collections` | `GET /api/v1/collections` (JSON) | weightroom/app.py:5192 | test_collection_pages, test_evaluation_studio, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/collections/{collection}` | `GET /api/v1/collections/{collection}` (JSON) | weightroom/app.py:5192 | test_collection_pages | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/collections/{collection}/sources/{chunk}` | `GET /api/v1/collections/{collection}/sources/{chunk}` (JSON) | weightroom/app.py:5284 | test_collection_pages | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/components` | `GET /api/v1/components` (JSON; needs manage-settings, restart-services) | weightroom/app.py:6887 | test_components | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/compute-nodes` | `GET /api/v1/compute-nodes` (JSON; needs manage-settings, restart-services, superuser) | weightroom/app.py:4617 | front_helpers, test_cards, test_compute_nodes_browser +7 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/databases/{operation:path}` | `GET /api/v1/databases/{operation:path}` (JSON; needs manage-settings) | weightroom/app.py:3738 | test_database_console, test_database_migration, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/docs` | `GET /api/v1/docs` (other) | weightroom/app.py:6861 | test_console_pages, test_doc_markdown, test_docs_browser +4 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/docs/ask` | `GET /api/v1/docs/ask` (JSON; needs manage-settings, use-tools) | weightroom/docs_help.py:104 | test_docs_help | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/docs/gaps` | `GET /api/v1/docs/gaps` (JSON; needs manage-settings) | weightroom/docs_help.py:180 | test_docs_help | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/docs/{section}` | `GET /api/v1/docs/{section}` (other) | weightroom/app.py:6861 | test_console_pages, test_docs_help, test_docs_library +1 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/docs/{section}/{topic}` | `GET /api/v1/docs/{section}/{topic}` (other) | weightroom/app.py:6861 | test_console_pages, test_docs_library, test_source_docs | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/downloads` | `GET /api/v1/downloads` (JSON) | weightroom/app.py:6613 | test_deferred_pages, test_platform_services, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/dry-fit` | `GET /api/v1/dry-fit` (JSON) | weightroom/app.py:2664 | test_fit_page, test_loadouts_browser, test_model_order +1 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/dry-fit/roles` | `GET /api/v1/dry-fit/roles` (JSON) | weightroom/app.py:2691 | test_fit_page | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/file` | `GET /api/v1/file` (JSON) | weightroom/app.py:6432 | test_file_inspector, test_file_library, test_file_model_helpers +2 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/files` | `GET /api/v1/files` (JSON) | weightroom/app.py:6286 | test_deferred_pages, test_file_index, test_file_inspector +4 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/fingerprints` | `GET /api/v1/fingerprints` (JSON; needs see-log) | weightroom/app.py:3823 | test_fingerprints, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/groups` | `GET /api/v1/groups` (JSON; needs manage-groups, manage-users, see-log) | weightroom/app.py:6093 | front_helpers, test_benchmark_pages, test_groups_browser +4 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/hub` | `GET /api/v1/hub` (JSON; needs manage-models) | weightroom/app.py:6548 | test_front_artifacts, test_model_discovery, test_platform_services +2 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/log` | `GET /api/v1/log` (JSON, file; needs stop) | weightroom/app.py:5558 | test_batch_history, test_collection_pages, test_log_workspace +1 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/log/choices` | `GET /api/v1/log/choices` (JSON; needs see-log) | weightroom/app.py:5629 | test_log_workspace, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/log/{number:int}` | `GET /api/v1/log/{number:int}` (JSON; needs manage-models, restart-services) | weightroom/app.py:5711 | test_diagnostic_models, test_log_workspace, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/media-models` | `GET /api/v1/media-models` (JSON; needs manage-models, manage-workflows) | mirrorwall/ui.py:67 | test_mirrorwall, test_platform_services, test_video_pages | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/models` | `GET /api/v1/models` (JSON; needs front-manage-plugins, manage-models) | weightroom/app.py:2486 | test_audio_model_install_browser, test_context, test_deferred_pages +11 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/models/editor` | `GET /api/v1/models/editor` (JSON; needs manage-models) | weightroom/app.py:2530 | test_deferred_pages, test_deferred_pages_browser, test_inference_engines +3 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/models/{name:path}` | `GET /api/v1/models/{name:path}` (JSON) | weightroom/app.py:2883 | model_form, test_deferred_pages, test_deferred_pages_browser +5 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/output` | `GET /api/v1/output` (JSON; needs restart-services) | weightroom/app.py:5779 | test_console_pages, test_diagnostic_models, test_system_logs +1 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/plugins` | `GET /api/v1/plugins` (JSON) | weightroom/plugin_pages.py:53 | test_front_artifacts, test_plugin_front | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/plugins/activity` | `GET /api/v1/plugins/activity` (JSON, stream, file; needs front-manage-plugins) | weightroom/plugin_pages.py:182 | test_plugin_activity, test_plugin_front | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/plugins/{plugin}` | `GET /api/v1/plugins/{plugin}` (JSON) | weightroom/plugin_pages.py:65 | test_plugin_activity, test_plugin_front | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/plugins/{plugin}/instances/{instance}` | `GET /api/v1/plugins/{plugin}/instances/{instance}` (JSON) | weightroom/plugin_pages.py:101 | test_plugin_front | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/reliability` | `GET /api/v1/reliability` (JSON, file) | weightroom/app.py:5644 | test_reliability_pages, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/requests` | `GET /api/v1/requests` (JSON, file) | weightroom/app.py:1687 | test_console_pages, test_observability, test_qa_followthrough +3 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/requests/{number:int}` | `GET /api/v1/requests/{number:int}` (JSON, file; needs manage-models, restart-services) | weightroom/app.py:1773 | test_console_pages, test_reliability_pages, test_request_diagnostics_pages +2 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/responses` | `GET /api/v1/responses` (JSON) | weightroom/response_views.py:52 | test_response_storage | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/responses/{identifier}` | `GET /api/v1/responses/{identifier}` (JSON) | weightroom/response_views.py:94 | test_response_storage | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/roles` | `GET /api/v1/roles` (JSON; needs manage-models) | weightroom/app.py:3393 | test_roles_page | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/schedules` | `GET /api/v1/schedules` (JSON; needs manage-settings) | weightroom/app.py:7006 | test_schedule_studio, test_schedules, test_setting_chat_retention +1 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/schedules/timing` | `GET /api/v1/schedules/timing` (JSON; needs manage-settings) | weightroom/app.py:7073 | test_schedule_studio | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/settings` | `GET /api/v1/settings` (JSON; needs manage-settings, restart-services) | weightroom/app.py:4384 | front_helpers, test_event_log_prune, test_model_image_settings +10 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/settings/history` | `GET /api/v1/settings/history` (JSON; needs manage-settings) | weightroom/app.py:4294 | test_setting_notifications, test_settings_history | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/settings/image` | `GET /api/v1/settings/image` (JSON; needs manage-settings) | weightroom/app.py:4570 | test_model_image_settings | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/settings/machine` | `GET /api/v1/settings/machine` (JSON; needs manage-settings) | weightroom/app.py:4322 | test_settings_history, test_settings_machine, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/shell` | `GET /api/v1/shell` (JSON) | weightroom/app.py:6673 | test_platform_services, test_reliability_pages, test_tool_chat_browser +2 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/status` | `GET /api/v1/status` (JSON; needs clear-line, drain, manage-models, stop, unload) | weightroom/app.py:1520 | test_console_browser, test_console_pages, test_polling_selection +3 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/strip/stream` | `GET /api/v1/strip/stream` (JSON, stream) | weightroom/app.py:6685 | front_helpers, test_console_browser, test_themes +1 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/system/audio` | `GET /api/v1/system/audio` (JSON; needs manage-settings, restart-services) | soundroom/ui.py:31 | test_front_artifacts, test_settings_filters, test_soundroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/system/voice` | `GET /api/v1/system/voice` (JSON; needs manage-settings, restart-services) | weightroom/app.py:4022 | test_voice_admin, test_voice_admin_workspace, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/system/voice/telephone` | `GET /api/v1/system/voice/telephone` (JSON; needs manage-settings) | weightroom/app.py:3943 | test_voice_telephone_keys | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/telemetry` | `GET /api/v1/telemetry` (JSON; needs front-wake, manage-settings) | weightroom/app.py:6759 | test_machines, test_node_lifecycle, test_telemetry_log_links +2 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/tools` | `GET /api/v1/tools` (JSON; needs manage-settings, restart-services) | weightroom/app.py:4891 | test_console_pages, test_docs_tools, test_setting_remote_mcp +2 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/usage` | `GET /api/v1/usage` (JSON) | weightroom/app.py:5502 | test_console_pages, test_qa_followthrough, test_setting_display +2 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/users` | `GET /api/v1/users` (JSON; needs manage-groups, see-log) | weightroom/app.py:5948 | front_helpers, test_sso_issuer, test_tool_access_pages +2 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/voice/status` | `GET /api/v1/voice/status` (JSON; needs manage-settings) | weightroom/app.py:4090 | test_voice_admin, test_voice_status_page | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/workflows` | `GET /api/v1/workflows` (JSON) | weightroom/app.py:5305 | test_evaluation_studio, test_weightroom, test_workflow_pages | console API on FastAPI (7) |  |  |  |
| `weightroom GET /api/v1/workflows/{workflow}` | `GET /api/v1/workflows/{workflow}` (JSON) | weightroom/app.py:5305 | test_evaluation_studio, test_workflow_pages | console API on FastAPI (7) |  |  |  |
| `weightroom GET /apps` | `GET /apps` (page) | weightroom/app.py:6708 | front_helpers, test_compose_mode, test_sso +3 | React page (11) |  |  |  |
| `weightroom GET /auth/{path}` | `GET /auth/{path}` (file) | AuthRoutes | test_sso, test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom GET /backups` | `GET /backups` (page) | weightroom/app.py:6708 | test_alerts, test_backups, test_console_browser +14 | React page (11) |  |  |  |
| `weightroom GET /backups/{backup_id}` | `GET /backups/{backup_id}` (page) | weightroom/app.py:6708 | test_backups, test_console_browser, test_default_node_inventory +4 | React page (11) |  |  |  |
| `weightroom GET /batches` | `GET /batches` (page) | weightroom/app.py:6708 | test_batch_history, test_batches, test_batches_browser +12 | React page (11) |  |  |  |
| `weightroom GET /batches/{number}` | `GET /batches/{number}` (page, file) | weightroom/app.py:3261 | test_app, test_batches, test_hosted_front +2 | React page (11) |  |  |  |
| `weightroom GET /benchmarks` | `GET /benchmarks` (other) | weightroom/app.py:2369 | test_backups, test_benchmark_lanes, test_benchmark_manage_browser +21 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /benchmarks/compare` | `GET /benchmarks/compare` (page) | weightroom/app.py:6708 | test_benchmark_browser, test_benchmark_pages, test_embedding_benchmarks +2 | React page (11) |  |  |  |
| `weightroom GET /benchmarks/manage` | `GET /benchmarks/manage` (page) | weightroom/app.py:6708 | test_benchmark_manage_browser, test_benchmark_pages, test_paired_json +3 | React page (11) |  |  |  |
| `weightroom GET /benchmarks/node-measurements` | `GET /benchmarks/node-measurements` (page) | weightroom/app.py:6708 | test_benchmark_browser, test_benchmark_pages, test_console_pages +8 | React page (11) |  |  |  |
| `weightroom GET /benchmarks/results` | `GET /benchmarks/results` (page) | weightroom/app.py:6708 | test_benchmark_browser, test_benchmark_pages, test_benchmark_results +8 | React page (11) |  |  |  |
| `weightroom GET /benchmarks/run/{number}` | `GET /benchmarks/run/{number}` (page, redirect) | weightroom/app.py:2285 | test_benchmark_run_browser, test_ui_consistency, test_weightroom | React page (11) |  |  |  |
| `weightroom GET /benchmarks/runs` | `GET /benchmarks/runs` (page) | weightroom/app.py:6708 | test_benchmark_browser, test_benchmark_lanes, test_benchmark_pages +9 | React page (11) |  |  |  |
| `weightroom GET /benchmarks/{section}` | `GET /benchmarks/{section}` (other) | weightroom/app.py:2369 | test_benchmark_browser, test_benchmark_lanes, test_benchmark_manage_browser +28 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /cards` | `GET /cards` (redirect; needs manage-settings) | weightroom/app.py:5010 | model_form, test_alerts, test_app +54 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /chat` | `GET /chat` (page) | weightroom/app.py:6708 | fake_llama_server, test_account_settings, test_alembic_history +76 | React page (11) |  |  |  |
| `weightroom GET /chat/classifier` | `GET /chat/classifier` (page) | weightroom/app.py:6708 | test_classifier_browser, test_classifiers | React page (11) |  |  |  |
| `weightroom GET /chat/extraction` | `GET /chat/extraction` (page) | weightroom/app.py:6708 | test_extraction_browser, test_platform_services, test_qa_followthrough | React page (11) |  |  |  |
| `weightroom GET /chat/extraction/api/{path:path}` | `GET /chat/extraction/api/{path:path}` (JSON) | weightroom/extraction_views.py:28 | test_qa_followthrough | console API on FastAPI (7) |  |  |  |
| `weightroom GET /chat/images` | `GET /chat/images` (page) | weightroom/app.py:6708 | test_generation_canvas, test_image_compare, test_mirrorwall +4 | React page (11) |  |  |  |
| `weightroom GET /chat/music` | `GET /chat/music` (page) | weightroom/app.py:6708 | test_account_settings, test_platform_services, test_soundroom +3 | React page (11) |  |  |  |
| `weightroom GET /chat/sounds` | `GET /chat/sounds` (page) | weightroom/app.py:6708 | test_platform_services, test_soundroom, test_soundroom_browser +2 | React page (11) |  |  |  |
| `weightroom GET /chat/speech` | `GET /chat/speech` (page) | weightroom/app.py:6708 | test_platform_services, test_soundroom, test_soundroom_browser +3 | React page (11) |  |  |  |
| `weightroom GET /chat/tools` | `GET /chat/tools` (page) | weightroom/app.py:6708 | test_tool_chat_browser | React page (11) |  |  |  |
| `weightroom GET /chat/tools/{ref}` | `GET /chat/tools/{ref}` (page) | weightroom/app.py:5121 | test_tool_chat_browser | React page (11) |  |  |  |
| `weightroom GET /chat/transcribe` | `GET /chat/transcribe` (page) | weightroom/app.py:6708 | test_audio_translations_browser, test_platform_services, test_soundroom +3 | React page (11) |  |  |  |
| `weightroom GET /chat/video` | `GET /chat/video` (page) | weightroom/app.py:6708 | test_ui_consistency, test_video_pages | React page (11) |  |  |  |
| `weightroom GET /chat/{ref}` | `GET /chat/{ref}` (page) | weightroom/app.py:5491 | fake_llama_server, test_account_settings, test_allowances +89 | React page (11) |  |  |  |
| `weightroom GET /civitai` | `GET /civitai` (page) | weightroom/app.py:6708 | test_front_artifacts, test_mirrorwall, test_model_discovery +6 | React page (11) |  |  |  |
| `weightroom GET /cloud-apis` | `GET /cloud-apis` (page) | weightroom/app.py:6708 | test_alert_guidance, test_bookmarkable_views, test_cloud_apis_browser +4 | React page (11) |  |  |  |
| `weightroom GET /collections` | `GET /collections` (page) | weightroom/app.py:6708 | test_chat_migration, test_collection_pages, test_collections +5 | React page (11) |  |  |  |
| `weightroom GET /collections/{collection}` | `GET /collections/{collection}` (page) | weightroom/app.py:5181 | test_collection_pages, test_parity_characterisation, test_soundroom +1 | React page (11) |  |  |  |
| `weightroom GET /collections/{collection}/documents/{document}/download` | `GET /collections/{collection}/documents/{document}/download` (other) | weightroom/app.py:5291 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /collections/{collection}/sources/{chunk}` | `GET /collections/{collection}/sources/{chunk}` (page) | weightroom/app.py:5181 | test_collection_pages, test_parity_characterisation, test_soundroom +1 | React page (11) |  |  |  |
| `weightroom GET /compute-nodes` | `GET /compute-nodes` (page) | weightroom/app.py:6708 | front_helpers, test_cards, test_compute_nodes_browser +11 | React page (11) |  |  |  |
| `weightroom GET /databases` | `GET /databases` (page) | weightroom/app.py:6708 | test_data_fingerprint, test_database_admin, test_database_console +6 | React page (11) |  |  |  |
| `weightroom GET /databases/{machine}/operation/{operation:path}` | `GET /databases/{machine}/operation/{operation:path}` (JSON; needs manage-settings) | weightroom/app.py:3759 | test_database_console | console API on FastAPI (7) |  |  |  |
| `weightroom GET /databases/{machine}/{database}/details` | `GET /databases/{machine}/{database}/details` (other; needs manage-settings) | weightroom/app.py:3781 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /databases/{machine}/{database}/dump` | `GET /databases/{machine}/{database}/dump` (file; needs manage-settings) | weightroom/app.py:3795 | test_alerts, test_database_console, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /docs` | `GET /docs` (page) | weightroom/app.py:6708 | test_baseline_capture, test_console_pages, test_doc_markdown +10 | React page (11) |  |  |  |
| `weightroom GET /docs/ask` | `GET /docs/ask` (page) | weightroom/app.py:6708 | test_docs_browser, test_docs_help | React page (11) |  |  |  |
| `weightroom GET /docs/gaps` | `GET /docs/gaps` (page) | weightroom/app.py:6708 | test_docs_browser, test_docs_help, test_parity_characterisation | React page (11) |  |  |  |
| `weightroom GET /docs/{section}` | `GET /docs/{section}` (page) | weightroom/app.py:6857 | api_shapes, fake_llama_server, test_api_guide +19 | React page (11) |  |  |  |
| `weightroom GET /docs/{section}/{topic}` | `GET /docs/{section}/{topic}` (page) | weightroom/app.py:6857 | api_shapes, fake_llama_server, test_api_guide +16 | React page (11) |  |  |  |
| `weightroom GET /dry-fit` | `GET /dry-fit` (page) | weightroom/app.py:6708 | test_fit_browser, test_fit_page, test_loadouts_browser +4 | React page (11) |  |  |  |
| `weightroom GET /file` | `GET /file` (page) | weightroom/app.py:6708 | fake_hub, model_form, test_app +54 | React page (11) |  |  |  |
| `weightroom GET /files` | `GET /files` (page) | weightroom/app.py:6708 | test_app, test_audio_model_install_browser, test_audio_models_browser +49 | React page (11) |  |  |  |
| `weightroom GET /fingerprints` | `GET /fingerprints` (page) | weightroom/app.py:6708 | test_app, test_fingerprints, test_navigation +2 | React page (11) |  |  |  |
| `weightroom GET /groups` | `GET /groups` (page) | weightroom/app.py:6708 | front_helpers, test_app, test_benchmark_pages +29 | React page (11) |  |  |  |
| `weightroom GET /groups/{name}` | `GET /groups/{name}` (page) | weightroom/app.py:5939 | front_helpers, test_app, test_bookmarkable_views +10 | React page (11) |  |  |  |
| `weightroom GET /guide` | `GET /guide` (redirect) | weightroom/app.py:6865 | test_alert_guidance, test_baseline_capture, test_doc_markdown +1 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /health` | `GET /health` (JSON) | loadcoach/suite_health.py:71 | fake_llama_server, test_app, test_database_admin +15 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /health/ready` | `GET /health/ready` (JSON) | loadcoach/suite_health.py:75 | test_compose_mode, test_host_settings, test_suite_app +4 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /hub` | `GET /hub` (page) | weightroom/app.py:6708 | test_app, test_front_artifacts, test_mirrorwall +7 | React page (11) |  |  |  |
| `weightroom GET /loadcoach/collections` | `GET /loadcoach/collections` (JSON) | weightroom/knowledge.py:358 | test_collections, test_default_node_inventory | console API on FastAPI (7) |  |  |  |
| `weightroom GET /loadcoach/collections/{collection}` | `GET /loadcoach/collections/{collection}` (JSON) | weightroom/knowledge.py:374 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /loadcoach/collections/{collection}/documents/{document}` | `GET /loadcoach/collections/{collection}/documents/{document}` (JSON, file) | weightroom/knowledge.py:390 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /loadcoach/collections/{collection}/sources/{chunk}` | `GET /loadcoach/collections/{collection}/sources/{chunk}` (JSON) | weightroom/knowledge.py:451 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /loadcoach/conversations` | `GET /loadcoach/conversations` (JSON) | weightroom/conversations.py:376 | test_chat_restart, test_default_node_inventory, test_front_chat +4 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /loadcoach/conversations/{ref}` | `GET /loadcoach/conversations/{ref}` (JSON) | weightroom/conversations.py:455 | test_app, test_chat_restart, test_front_chat +4 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /loadcoach/conversations/{ref}/stream` | `GET /loadcoach/conversations/{ref}/stream` (JSON, stream) | weightroom/conversations.py:557 | test_front_chat, test_plugin_front | console API on FastAPI (7) |  |  |  |
| `weightroom GET /loadcoach/tool-conversations` | `GET /loadcoach/tool-conversations` (JSON) | weightroom/tool_chat.py:105 | test_tool_chat | console API on FastAPI (7) |  |  |  |
| `weightroom GET /loadcoach/tool-conversations/tools` | `GET /loadcoach/tool-conversations/tools` (JSON) | weightroom/tool_chat.py:98 | test_tool_chat | console API on FastAPI (7) |  |  |  |
| `weightroom GET /loadcoach/tool-conversations/{ref}` | `GET /loadcoach/tool-conversations/{ref}` (JSON) | weightroom/tool_chat.py:110 | test_parity_characterisation, test_tool_chat | console API on FastAPI (7) |  |  |  |
| `weightroom GET /loadcoach/workflows` | `GET /loadcoach/workflows` (JSON) | weightroom/workflows.py:337 | test_default_node_inventory, test_workflows | console API on FastAPI (7) |  |  |  |
| `weightroom GET /loadcoach/workflows/{workflow}` | `GET /loadcoach/workflows/{workflow}` (JSON) | weightroom/workflows.py:423 | test_workflows | console API on FastAPI (7) |  |  |  |
| `weightroom GET /log` | `GET /log` (page) | weightroom/app.py:6708 | test_alert_guidance, test_app, test_batch_history +24 | React page (11) |  |  |  |
| `weightroom GET /log/{number:int}` | `GET /log/{number:int}` (redirect) | weightroom/app.py:5701 | test_diagnostic_models, test_log_workspace, test_parity_characterisation +3 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /machines` | `GET /machines` (redirect) | weightroom/app.py:6845 | test_api_guide, test_app, test_audio_install_targets +36 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /mirrorwall-api/{action:path}` | `GET /mirrorwall-api/{action:path}` (other; needs unlogged) | mirrorwall/ui.py:144 | test_generation_canvas, test_image_compare, test_image_studio +8 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /mirrorwall-discovery` | `GET /mirrorwall-discovery` (other; needs manage-models) | mirrorwall/ui.py:291 | test_front_artifacts, test_model_discovery, test_model_image_settings_browser +1 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /mirrorwall-models` | `GET /mirrorwall-models` (JSON; needs manage-models) | mirrorwall/ui.py:191 | test_gpu_inventory, test_image_install_docker, test_image_install_targets +4 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /model-files` | `GET /model-files` (other; needs manage-models) | weightroom/app.py:2614 | test_audio_models_browser, test_compute_nodes_browser, test_console_polish +8 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /models` | `GET /models` (page) | weightroom/app.py:6708 | fake_hub, fake_llama_server, front_helpers +157 | React page (11) |  |  |  |
| `weightroom GET /models/audio` | `GET /models/audio` (page) | weightroom/app.py:6708 | test_audio_model_install_browser, test_audio_models_browser, test_console_polish +9 | React page (11) |  |  |  |
| `weightroom GET /models/image-workflows` | `GET /models/image-workflows` (page) | weightroom/app.py:6708 | test_image_workflow_page, test_mirrorwall | React page (11) |  |  |  |
| `weightroom GET /models/images` | `GET /models/images` (page) | weightroom/app.py:6708 | test_gpu_inventory, test_image_install_docker, test_image_studio +5 | React page (11) |  |  |  |
| `weightroom GET /models/images/samplers` | `GET /models/images/samplers` (page) | weightroom/app.py:6708 | test_mirrorwall, test_navigation, test_sampler_comparison | React page (11) |  |  |  |
| `weightroom GET /models/images/workflows` | `GET /models/images/workflows` (page) | weightroom/app.py:6708 | test_image_studio, test_mirrorwall, test_model_image_settings_browser +1 | React page (11) |  |  |  |
| `weightroom GET /models/video` | `GET /models/video` (page) | weightroom/app.py:6708 | test_alert_guidance, test_ui_consistency, test_video_pages | React page (11) |  |  |  |
| `weightroom GET /models/{name:path}` | `GET /models/{name:path}` (page, redirect) | weightroom/app.py:2889 | fake_hub, fingerprint_samples, model_form +68 | React page (11) |  |  |  |
| `weightroom GET /oauth/authorize` | `GET /oauth/authorize` (other) | weightroom/sso_views.py:170 | test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom GET /oauth/authorize/resume` | `GET /oauth/authorize/resume` (other) | weightroom/sso_views.py:179 | test_sso | console API on FastAPI (7) |  |  |  |
| `weightroom GET /oauth/cancel` | `GET /oauth/cancel` (redirect) | weightroom/sso_views.py:228 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /oauth/end-session` | `GET /oauth/end-session` (page, redirect) | weightroom/sso_views.py:237 | test_parity_characterisation, test_sso_issuer | React page (11) |  |  |  |
| `weightroom GET /oauth/jwks` | `GET /oauth/jwks` (JSON) | weightroom/sso_views.py:283 | test_sso | console API on FastAPI (7) |  |  |  |
| `weightroom GET /oauth/userinfo` | `GET /oauth/userinfo` (JSON) | weightroom/sso_views.py:283 | test_sso, test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom GET /output` | `GET /output` (page) | weightroom/app.py:6708 | plugin_helpers, test_alert_guidance, test_app +43 | React page (11) |  |  |  |
| `weightroom GET /outside` | `GET /outside` (redirect) | weightroom/app.py:3379 | test_backups, test_database_consolidation, test_database_operations +5 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /owg/docs/abilities` | `GET /owg/docs/abilities` (JSON; needs manage-settings, use-tools) | weightroom/docs_views.py:349 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /owg/docs/article` | `GET /owg/docs/article` (JSON; needs manage-settings, use-tools) | weightroom/docs_views.py:349 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /owg/docs/catalogue` | `GET /owg/docs/catalogue` (JSON; needs manage-settings, use-tools) | weightroom/docs_views.py:349 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /owg/docs/endpoints` | `GET /owg/docs/endpoints` (JSON; needs manage-settings, use-tools) | weightroom/docs_views.py:349 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /owg/docs/search` | `GET /owg/docs/search` (JSON; needs manage-settings, use-tools) | weightroom/docs_views.py:349 | test_docs_tools | console API on FastAPI (7) |  |  |  |
| `weightroom GET /owg/docs/settings` | `GET /owg/docs/settings` (JSON; needs manage-settings, use-tools) | weightroom/docs_views.py:349 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /owg/docs/source` | `GET /owg/docs/source` (JSON; needs manage-settings, use-tools) | weightroom/docs_views.py:349 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /owg/sso/challenges/{rest:path}` | `GET /owg/sso/challenges/{rest:path}` (JSON) | weightroom/sso_views.py:283 | test_sso, test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom GET /owg/sso/my-apps` | `GET /owg/sso/my-apps` (JSON) | weightroom/sso_views.py:283 | test_sso, test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom GET /plugins` | `GET /plugins` (page) | weightroom/app.py:6708 | plugin_helpers, test_api_guide, test_backups +13 | React page (11) |  |  |  |
| `weightroom GET /plugins/activity` | `GET /plugins/activity` (page) | weightroom/app.py:6708 | test_console_pages, test_plugin_activity, test_plugin_front +2 | React page (11) |  |  |  |
| `weightroom GET /plugins/{plugin}` | `GET /plugins/{plugin}` (page) | weightroom/app.py:6708 | test_app, test_backups, test_console_pages +8 | React page (11) |  |  |  |
| `weightroom GET /plugins/{plugin}/instances/{instance}` | `GET /plugins/{plugin}/instances/{instance}` (page) | weightroom/app.py:6708 | test_plugin_front, test_ui_consistency | React page (11) |  |  |  |
| `weightroom GET /plugins/{plugin}/instances/{instance}/installer` | `GET /plugins/{plugin}/instances/{instance}/installer` (page) | weightroom/plugin_pages.py:255 | test_plugin_front | React page (11) |  |  |  |
| `weightroom GET /pulse` | `GET /pulse` (page) | weightroom/app.py:6973 | test_weightroom | React page (11) |  |  |  |
| `weightroom GET /reliability` | `GET /reliability` (page) | weightroom/app.py:6708 | test_alert_guidance, test_console_pages, test_database_consolidation +6 | React page (11) |  |  |  |
| `weightroom GET /requests` | `GET /requests` (page) | weightroom/app.py:6708 | test_alert_guidance, test_allowances, test_app +26 | React page (11) |  |  |  |
| `weightroom GET /requests/{number:int}` | `GET /requests/{number:int}` (page) | weightroom/app.py:1766 | test_app, test_collection_pages, test_console_browser +15 | React page (11) |  |  |  |
| `weightroom GET /responses` | `GET /responses` (page) | weightroom/app.py:6708 | test_api_guide, test_database_operations, test_docs_help +12 | React page (11) |  |  |  |
| `weightroom GET /responses/{identifier}` | `GET /responses/{identifier}` (page, JSON, redirect, file) | weightroom/response_views.py:115 | test_parity_characterisation, test_response_storage, test_responses +2 | React page (11) |  |  |  |
| `weightroom GET /roles` | `GET /roles` (page) | weightroom/app.py:6708 | test_backups, test_database_consolidation, test_database_migration +11 | React page (11) |  |  |  |
| `weightroom GET /schedules` | `GET /schedules` (page) | weightroom/app.py:6708 | test_bookmarkable_views, test_front_tasks, test_installer +7 | React page (11) |  |  |  |
| `weightroom GET /settings` | `GET /settings` (page) | weightroom/app.py:6708 | front_helpers, plugin_helpers, test_alerts +125 | React page (11) |  |  |  |
| `weightroom GET /settings/alerts` | `GET /settings/alerts` (page) | weightroom/app.py:6708 | test_setting_notifications, test_settings_workspace, test_ui_consistency | React page (11) |  |  |  |
| `weightroom GET /settings/downloads` | `GET /settings/downloads` (page) | weightroom/app.py:6708 | test_setting_downloads, test_ui_consistency | React page (11) |  |  |  |
| `weightroom GET /settings/history` | `GET /settings/history` (page) | weightroom/app.py:6708 | test_parity_characterisation, test_setting_downloads, test_setting_notifications +2 | React page (11) |  |  |  |
| `weightroom GET /settings/image` | `GET /settings/image` (page) | weightroom/app.py:6708 | test_front_artifacts, test_model_image_settings, test_model_image_settings_browser +2 | React page (11) |  |  |  |
| `weightroom GET /settings/limits` | `GET /settings/limits` (page) | weightroom/app.py:6708 | test_setting_limits, test_ui_consistency | React page (11) |  |  |  |
| `weightroom GET /settings/machine` | `GET /settings/machine` (page) | weightroom/app.py:6708 | test_console_browser, test_settings_history, test_settings_machine +2 | React page (11) |  |  |  |
| `weightroom GET /settings/requests` | `GET /settings/requests` (page) | weightroom/app.py:6708 | test_node_choice, test_setting_admission, test_settings_restart +2 | React page (11) |  |  |  |
| `weightroom GET /settings/retention` | `GET /settings/retention` (page) | weightroom/app.py:6708 | test_setting_chat_retention, test_settings_workspace, test_ui_consistency | React page (11) |  |  |  |
| `weightroom GET /settings/security` | `GET /settings/security` (page) | weightroom/app.py:6708 | test_setting_security, test_ui_consistency | React page (11) |  |  |  |
| `weightroom GET /settings/video` | `GET /settings/video` (page) | weightroom/app.py:6708 | test_ui_consistency, test_video_pages | React page (11) |  |  |  |
| `weightroom GET /settings/{section}` | `GET /settings/{section}` (page, redirect; needs manage-settings) | weightroom/app.py:4552 | test_alerts, test_app, test_backups +76 | React page (11) |  |  |  |
| `weightroom GET /sign-in` | `GET /sign-in` (page, redirect) | weightroom/app.py:1421 | test_app, test_app_view, test_console_browser +17 | React page (11) |  |  |  |
| `weightroom GET /soundroom-api/{action:path}` | `GET /soundroom-api/{action:path}` (JSON; needs unlogged) | soundroom/ui.py:96 | test_account_settings, test_audio_translations, test_audio_translations_browser +4 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /soundroom-installations` | `GET /soundroom-installations` (JSON; needs manage-models) | soundroom/ui.py:166 | test_audio_install_targets, test_audio_models_browser, test_model_install_browser | console API on FastAPI (7) |  |  |  |
| `weightroom GET /soundroom-models` | `GET /soundroom-models` (JSON; needs manage-models) | soundroom/ui.py:144 | test_audio_install_targets, test_audio_model_install_browser, test_audio_models_browser +3 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /soundroom-static/{path}` | `GET /soundroom-static/{path}` (file) | StaticFiles | test_soundroom | console API on FastAPI (7) |  |  |  |
| `weightroom GET /sso/adopt` | `GET /sso/adopt` (redirect) | weightroom/sso_views.py:258 | test_sso, test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom GET /sso/console` | `GET /sso/console` (redirect) | weightroom/sso_views.py:269 | test_sso, test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom GET /sso/console/done` | `GET /sso/console/done` (redirect) | weightroom/sso_views.py:299 | test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom GET /static/{path}` | `GET /static/{path}` (file) | StaticFiles | test_account_settings, test_installer_update, test_machine_telemetry +10 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /status` | `GET /status` (page) | weightroom/app.py:6708 | fake_llama_server, front_helpers, test_account_settings +119 | React page (11) |  |  |  |
| `weightroom GET /strip` | `GET /strip` (page) | weightroom/app.py:6636 | front_helpers, test_console_browser, test_node_lifecycle +1 | React page (11) |  |  |  |
| `weightroom GET /strip/stream` | `GET /strip/stream` (JSON, stream) | weightroom/app.py:6641 | front_helpers, test_allowances, test_console_browser +5 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /system/audio` | `GET /system/audio` (page) | weightroom/app.py:6708 | test_front_artifacts, test_platform_services, test_settings_filters +2 | React page (11) |  |  |  |
| `weightroom GET /system/components` | `GET /system/components` (page) | weightroom/app.py:6708 | test_components, test_voice_status_page | React page (11) |  |  |  |
| `weightroom GET /system/voice` | `GET /system/voice` (page) | weightroom/app.py:6708 | test_front_artifacts, test_platform_services, test_ui_consistency +3 | React page (11) |  |  |  |
| `weightroom GET /system/voice/recordings` | `GET /system/voice/recordings` (other; needs manage-settings) | weightroom/app.py:4142 | test_voice_admin | console API on FastAPI (7) |  |  |  |
| `weightroom GET /system/voice/status` | `GET /system/voice/status` (page) | weightroom/app.py:6708 | test_ui_consistency, test_voice_status_page | React page (11) |  |  |  |
| `weightroom GET /system/voice/telephone` | `GET /system/voice/telephone` (page) | weightroom/app.py:6708 | test_ui_consistency, test_voice_admin_workspace, test_voice_phone_access +3 | React page (11) |  |  |  |
| `weightroom GET /telemetry` | `GET /telemetry` (page) | weightroom/app.py:6708 | test_alert_guidance, test_backups, test_console_pages +14 | React page (11) |  |  |  |
| `weightroom GET /telemetry/{fingerprint}` | `GET /telemetry/{fingerprint}` (page) | weightroom/app.py:6849 | test_machine_telemetry, test_parity_characterisation, test_telemetry_workspace +2 | React page (11) |  |  |  |
| `weightroom GET /tools` | `GET /tools` (page) | weightroom/app.py:6708 | fake_llama_server, front_helpers, test_app +56 | React page (11) |  |  |  |
| `weightroom GET /usage` | `GET /usage` (page) | weightroom/app.py:6708 | fake_llama_server, plugin_helpers, test_allowances +35 | React page (11) |  |  |  |
| `weightroom GET /users` | `GET /users` (page) | weightroom/app.py:6708 | front_helpers, test_app, test_backups +17 | React page (11) |  |  |  |
| `weightroom GET /users/{name}` | `GET /users/{name}` (other) | weightroom/app.py:5934 | front_helpers, test_app, test_benchmarks +21 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /video-api` | `GET /video-api` (JSON; needs unlogged) | mirrorwall/ui.py:88 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom GET /video-api/{action:path}` | `GET /video-api/{action:path}` (JSON; needs unlogged) | mirrorwall/ui.py:88 | test_video_pages | console API on FastAPI (7) |  |  |  |
| `weightroom GET /video-models` | `GET /video-models` (JSON; needs manage-models) | mirrorwall/ui.py:191 | test_video_pages | console API on FastAPI (7) |  |  |  |
| `weightroom GET /voice` | `GET /voice` (page) | weightroom/app.py:6708 | test_account_settings, test_api_guide, test_audio_install_targets +53 | React page (11) |  |  |  |
| `weightroom GET /voice/browser/config` | `GET /voice/browser/config` (JSON) | weightroom/app.py:3858 | test_voice_admin, test_voice_studio | console API on FastAPI (7) |  |  |  |
| `weightroom GET /voice/desktop` | `GET /voice/desktop` (page) | weightroom/app.py:6708 | test_benchmark_pages, test_platform_services, test_ui_consistency +2 | React page (11) |  |  |  |
| `weightroom GET /voice/static/{path}` | `GET /voice/static/{path}` (file) | StaticFiles | test_source_docs, test_voice_admin, test_voice_browser +1 | console API on FastAPI (7) |  |  |  |
| `weightroom GET /web/assets/{path}` | `GET /web/assets/{path}` (file) | StaticFiles | test_web_console | console API on FastAPI (7) |  |  |  |
| `weightroom GET /workflows` | `GET /workflows` (page) | weightroom/app.py:6708 | test_api_guide, test_chat_migration, test_default_node_inventory +15 | React page (11) |  |  |  |
| `weightroom GET /workflows/{workflow}` | `GET /workflows/{workflow}` (page) | weightroom/app.py:5298 | test_evaluation_studio, test_soundroom, test_ui_consistency +2 | React page (11) |  |  |  |
| `weightroom PATCH /chat/extraction/api/{path:path}` | `PATCH /chat/extraction/api/{path:path}` (JSON) | weightroom/extraction_views.py:28 | test_qa_followthrough | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/display` | `POST /account/display` (redirect) | weightroom/app.py:6964 | test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/keys` | `POST /account/keys` (redirect) | weightroom/app.py:1930 | test_account_settings, test_console_browser, test_console_pages +5 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/keys/{key_id}/remove` | `POST /account/keys/{key_id}/remove` (other) | weightroom/app.py:1950 | test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/notices/read` | `POST /account/notices/read` (redirect) | weightroom/account_views.py:157 | test_account_settings, test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/notifications/credentials/{kind}` | `POST /account/notifications/credentials/{kind}` (redirect) | weightroom/notification_views.py:40 | test_setting_notifications | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/notifications/test/{channel}` | `POST /account/notifications/test/{channel}` (redirect) | weightroom/notification_views.py:68 | test_setting_notifications | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/password` | `POST /account/password` (other) | weightroom/app.py:1919 | test_parity_characterisation, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/phone-numbers/{action}` | `POST /account/phone-numbers/{action}` (redirect; needs front-phone) | weightroom/app.py:1879 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/preferences/images` | `POST /account/preferences/images` (redirect; needs manage-models) | weightroom/account_views.py:117 | test_mirrorwall | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/preferences/{section}` | `POST /account/preferences/{section}` (redirect) | weightroom/account_views.py:91 | test_account_settings, test_mirrorwall, test_setting_notifications | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/sessions/end-others` | `POST /account/sessions/end-others` (redirect) | weightroom/account_views.py:128 | test_account_settings | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/sessions/{identifier}/remove` | `POST /account/sessions/{identifier}/remove` (redirect) | weightroom/account_views.py:128 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom POST /account/shared-sign-ins/{identifier}/remove` | `POST /account/shared-sign-ins/{identifier}/remove` (redirect) | weightroom/account_views.py:138 | test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom POST /alerts/{identifier}` | `POST /alerts/{identifier}` (redirect; needs manage-settings) | weightroom/app.py:7214 | test_alert_desk, test_setting_notifications | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/allowances` | `POST /api/v1/allowances` (JSON; needs manage-settings, restart-services) | weightroom/app.py:5517 | test_allowances, test_setting_spending | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/ask` | `POST /api/v1/ask` (JSON) | weightroom/app.py:5737 | test_console_browser, test_system_logs, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/backups` | `POST /api/v1/backups` (JSON; needs manage-settings) | weightroom/app.py:3533 | test_alerts, test_schedules, test_source_docs +1 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/backups/retention` | `POST /api/v1/backups/retention` (JSON; needs manage-settings) | weightroom/app.py:3618 | test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/benchmarks/manage` | `POST /api/v1/benchmarks/manage` (JSON; needs manage-settings) | weightroom/app.py:2343 | test_benchmark_manage_browser, test_benchmark_pages, test_tool_benchmarks +1 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/chat` | `POST /api/v1/chat` (JSON, file) | weightroom/app.py:5434 | test_account_settings, test_chat_controls, test_plugin_front +5 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/chat/classifier/{action}` | `POST /api/v1/chat/classifier/{action}` (JSON; needs manage-models) | weightroom/classifier_views.py:42 | test_classifier_browser, test_classifiers, test_qa_followthrough | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/chat/tools` | `POST /api/v1/chat/tools` (JSON) | weightroom/app.py:5151 | test_tool_chat_browser | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/chat/tools/{operation:path}` | `POST /api/v1/chat/tools/{operation:path}` (JSON) | weightroom/app.py:5151 | test_tool_chat_browser | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/chat/{ref}` | `POST /api/v1/chat/{ref}` (JSON) | weightroom/app.py:5444 | test_chat_controls, test_classifier_browser, test_classifiers +3 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/chat/{ref}/messages` | `POST /api/v1/chat/{ref}/messages` (JSON) | weightroom/app.py:5444 | test_chat_controls, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/chat/{ref}/stop` | `POST /api/v1/chat/{ref}/stop` (JSON) | weightroom/app.py:5444 | test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/cloud-apis` | `POST /api/v1/cloud-apis` (JSON; needs manage-hosted) | weightroom/app.py:3273 | test_bookmarkable_views, test_cloud_apis_browser, test_console_browser +1 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/collections` | `POST /api/v1/collections` (JSON) | weightroom/app.py:5224 | test_collection_pages, test_evaluation_studio, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/collections/{collection}` | `POST /api/v1/collections/{collection}` (JSON) | weightroom/app.py:5224 | test_collection_pages | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/compute-nodes/engines` | `POST /api/v1/compute-nodes/engines` (JSON) | weightroom/app.py:4761 | test_inference_engines, test_strata_integration | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/compute-nodes/gpus` | `POST /api/v1/compute-nodes/gpus` (JSON) | weightroom/app.py:4737 | test_cards, test_compute_nodes_browser, test_gpu_inventory +3 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/compute-nodes/lifecycle` | `POST /api/v1/compute-nodes/lifecycle` (JSON) | weightroom/app.py:4723 | test_node_lifecycle | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/compute-nodes/machine-key` | `POST /api/v1/compute-nodes/machine-key` (JSON) | weightroom/app.py:4812 | test_machine_key | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/compute-nodes/pair` | `POST /api/v1/compute-nodes/pair` (JSON; needs superuser) | weightroom/app.py:4832 | test_pairing | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/databases/{operation:path}` | `POST /api/v1/databases/{operation:path}` (JSON; needs manage-settings) | weightroom/app.py:3738 | test_database_console, test_database_migration, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/docs/ask` | `POST /api/v1/docs/ask` (JSON, stream; needs use-tools) | weightroom/docs_help.py:118 | test_docs_help | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/docs/gaps` | `POST /api/v1/docs/gaps` (JSON; needs manage-settings) | weightroom/docs_help.py:180 | test_docs_help | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/downloads` | `POST /api/v1/downloads` (JSON) | weightroom/app.py:6613 | test_deferred_pages, test_platform_services, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/dry-fit` | `POST /api/v1/dry-fit` (JSON; needs manage-models) | weightroom/app.py:2705 | test_fit_page, test_loadouts_browser, test_model_order +1 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/file` | `POST /api/v1/file` (JSON) | weightroom/app.py:6466 | test_file_inspector, test_file_library, test_file_model_helpers +2 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/files` | `POST /api/v1/files` (JSON) | weightroom/app.py:6312 | test_deferred_pages, test_file_index, test_file_inspector +4 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/groups` | `POST /api/v1/groups` (JSON) | weightroom/app.py:6132 | front_helpers, test_benchmark_pages, test_groups_browser +4 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/groups/{name}` | `POST /api/v1/groups/{name}` (JSON) | weightroom/app.py:6147 | front_helpers, test_setting_limits, test_sso_issuer +2 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/hub` | `POST /api/v1/hub` (JSON; needs manage-models) | weightroom/app.py:6594 | test_front_artifacts, test_model_discovery, test_platform_services +2 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/model-installations/{number}/retry` | `POST /api/v1/model-installations/{number}/retry` (JSON; needs manage-models) | weightroom/app.py:2070 | test_model_install | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/models` | `POST /api/v1/models` (JSON; needs manage-models) | weightroom/app.py:2744 | test_audio_model_install_browser, test_context, test_deferred_pages +11 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/models/measure` | `POST /api/v1/models/measure` (JSON; needs manage-models) | weightroom/app.py:2596 | test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/models/{name:path}` | `POST /api/v1/models/{name:path}` (JSON) | weightroom/app.py:3030 | model_form, test_deferred_pages, test_deferred_pages_browser +5 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/plugins/{plugin}` | `POST /api/v1/plugins/{plugin}` (JSON) | weightroom/plugin_pages.py:65 | test_plugin_activity, test_plugin_front | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/plugins/{plugin}/instances/{instance}` | `POST /api/v1/plugins/{plugin}/instances/{instance}` (JSON) | weightroom/plugin_pages.py:101 | test_plugin_front | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/roles` | `POST /api/v1/roles` (JSON; needs manage-models) | weightroom/app.py:3393 | test_roles_page | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/schedules` | `POST /api/v1/schedules` (JSON; needs manage-settings) | weightroom/app.py:7006 | test_schedule_studio, test_schedules, test_setting_chat_retention +1 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/schedules/{identifier}` | `POST /api/v1/schedules/{identifier}` (JSON; needs manage-settings) | weightroom/app.py:7095 | test_schedule_studio | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/settings/history` | `POST /api/v1/settings/history` (JSON; needs manage-settings) | weightroom/app.py:4294 | test_setting_notifications, test_settings_history | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/settings/image` | `POST /api/v1/settings/image` (JSON; needs manage-settings) | weightroom/app.py:4570 | test_model_image_settings | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/settings/model-files` | `POST /api/v1/settings/model-files` (JSON; needs manage-settings) | weightroom/app.py:4517 | test_file_library, test_front_artifacts | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/settings/{program}` | `POST /api/v1/settings/{program}` (JSON; needs manage-settings) | weightroom/app.py:4446 | test_compute_nodes_browser, test_file_library, test_front_artifacts +15 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/system/voice/preview` | `POST /api/v1/system/voice/preview` (JSON; needs manage-settings) | weightroom/app.py:4155 | test_voice_admin | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/system/voice/regenerate` | `POST /api/v1/system/voice/regenerate` (JSON; needs manage-settings) | weightroom/app.py:4178 | test_voice_admin | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/system/voice/telephone` | `POST /api/v1/system/voice/telephone` (JSON; needs manage-settings) | weightroom/app.py:3943 | test_voice_telephone_keys | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/tools` | `POST /api/v1/tools` (JSON; needs manage-settings, restart-services) | weightroom/app.py:4891 | test_console_pages, test_docs_tools, test_setting_remote_mcp +2 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/tools/message` | `POST /api/v1/tools/message` (JSON; needs manage-settings) | weightroom/app.py:4976 | test_console_browser, test_console_pages, test_docs_tools +1 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/tools/remotes` | `POST /api/v1/tools/remotes` (JSON; needs superuser) | weightroom/remote_views.py:47 | test_setting_remote_mcp | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/users` | `POST /api/v1/users` (JSON) | weightroom/app.py:5981 | front_helpers, test_sso_issuer, test_tool_access_pages +2 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/users/{name}` | `POST /api/v1/users/{name}` (JSON) | weightroom/app.py:6013 | front_helpers, test_collection_pages, test_response_storage +2 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/voice/calls/{call_id}/end` | `POST /api/v1/voice/calls/{call_id}/end` (JSON; needs manage-settings) | weightroom/app.py:4112 | test_voice_status_page | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/workflows` | `POST /api/v1/workflows` (JSON) | weightroom/app.py:5344 | test_evaluation_studio, test_weightroom, test_workflow_pages | console API on FastAPI (7) |  |  |  |
| `weightroom POST /api/v1/workflows/{workflow}` | `POST /api/v1/workflows/{workflow}` (JSON) | weightroom/app.py:5344 | test_evaluation_studio, test_workflow_pages | console API on FastAPI (7) |  |  |  |
| `weightroom POST /batches` | `POST /batches` (redirect; needs stop) | weightroom/app.py:3224 | test_batch_history, test_batches, test_batches_browser +12 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /benchmarks/{section}` | `POST /benchmarks/{section}` (redirect) | weightroom/app.py:2375 | test_benchmark_browser, test_benchmark_lanes, test_benchmark_manage_browser +28 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /chat/extraction/api/{path:path}` | `POST /chat/extraction/api/{path:path}` (JSON) | weightroom/extraction_views.py:28 | test_qa_followthrough | console API on FastAPI (7) |  |  |  |
| `weightroom POST /control` | `POST /control` (redirect) | weightroom/app.py:1632 | test_alert_guidance, test_app, test_benchmark_server_cleanup +20 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /databases/migrations/{profile}/preview` | `POST /databases/migrations/{profile}/preview` (page; needs manage-settings) | weightroom/app.py:3702 | test_database_migration | React page (11) |  |  |  |
| `weightroom POST /databases/migrations/{profile}/start` | `POST /databases/migrations/{profile}/start` (page, redirect; needs manage-settings) | weightroom/app.py:3717 | test_database_migration | React page (11) |  |  |  |
| `weightroom POST /databases/{machine}/operation/{operation:path}` | `POST /databases/{machine}/operation/{operation:path}` (JSON; needs manage-settings) | weightroom/app.py:3759 | test_database_console | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/collections` | `POST /loadcoach/collections` (JSON) | weightroom/knowledge.py:358 | test_collections, test_default_node_inventory | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/collections/{collection}` | `POST /loadcoach/collections/{collection}` (JSON) | weightroom/knowledge.py:374 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/collections/{collection}/documents` | `POST /loadcoach/collections/{collection}/documents` (JSON, file) | weightroom/knowledge.py:390 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/collections/{collection}/documents/{document}/cancel` | `POST /loadcoach/collections/{collection}/documents/{document}/cancel` (JSON) | weightroom/knowledge.py:410 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/collections/{collection}/documents/{document}/index` | `POST /loadcoach/collections/{collection}/documents/{document}/index` (JSON) | weightroom/knowledge.py:410 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/collections/{collection}/query` | `POST /loadcoach/collections/{collection}/query` (JSON) | weightroom/knowledge.py:461 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/conversations` | `POST /loadcoach/conversations` (JSON, file; needs unlogged) | weightroom/conversations.py:381 | test_chat_restart, test_default_node_inventory, test_front_chat +4 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/conversations/spoken` | `POST /loadcoach/conversations/spoken` (JSON) | weightroom/conversations.py:429 | test_soundroom, test_voice_gateway | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/conversations/{ref}` | `POST /loadcoach/conversations/{ref}` (JSON) | weightroom/conversations.py:464 | test_app, test_chat_restart, test_front_chat +4 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/conversations/{ref}/messages` | `POST /loadcoach/conversations/{ref}/messages` (JSON, file) | weightroom/conversations.py:485 | test_front_chat, test_plugin_front, test_roles | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/conversations/{ref}/stop` | `POST /loadcoach/conversations/{ref}/stop` (JSON) | weightroom/conversations.py:532 | test_front_chat | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/tool-conversations` | `POST /loadcoach/tool-conversations` (JSON) | weightroom/tool_chat.py:132 | test_tool_chat | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/tool-conversations/{ref}` | `POST /loadcoach/tool-conversations/{ref}` (JSON) | weightroom/tool_chat.py:138 | test_parity_characterisation, test_tool_chat | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/tool-conversations/{ref}/actions` | `POST /loadcoach/tool-conversations/{ref}/actions` (JSON) | weightroom/tool_chat.py:190 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/workflows` | `POST /loadcoach/workflows` (JSON) | weightroom/workflows.py:337 | test_default_node_inventory, test_workflows | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/workflows/prompts` | `POST /loadcoach/workflows/prompts` (JSON) | weightroom/workflows.py:407 | test_workflows | console API on FastAPI (7) |  |  |  |
| `weightroom POST /loadcoach/workflows/{workflow}` | `POST /loadcoach/workflows/{workflow}` (JSON) | weightroom/workflows.py:423 | test_workflows | console API on FastAPI (7) |  |  |  |
| `weightroom POST /log/reliability` | `POST /log/reliability` (redirect) | weightroom/app.py:5688 | test_reliability_pages | console API on FastAPI (7) |  |  |  |
| `weightroom POST /machine/power/{action}` | `POST /machine/power/{action}` (other) | weightroom/app.py:6940 | test_telemetry_workspace | console API on FastAPI (7) |  |  |  |
| `weightroom POST /machine/services/{name}/{action}` | `POST /machine/services/{name}/{action}` (page; needs restart-services) | weightroom/app.py:6909 | test_settings_restart, test_telemetry_workspace, test_weightroom | React page (11) |  |  |  |
| `weightroom POST /mirrorwall-api/{action:path}` | `POST /mirrorwall-api/{action:path}` (other; needs unlogged) | mirrorwall/ui.py:144 | test_generation_canvas, test_image_compare, test_image_studio +8 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /mirrorwall-discovery` | `POST /mirrorwall-discovery` (other; needs manage-models) | mirrorwall/ui.py:291 | test_front_artifacts, test_model_discovery, test_model_image_settings_browser +1 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /mirrorwall-models` | `POST /mirrorwall-models` (other; needs manage-models) | mirrorwall/ui.py:221 | test_gpu_inventory, test_image_install_docker, test_image_install_targets +4 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /mirrorwall-models/check` | `POST /mirrorwall-models/check` (other; needs manage-models) | mirrorwall/ui.py:262 | test_image_library_check, test_image_studio, test_model_install_browser +1 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /mirrorwall-models/rename` | `POST /mirrorwall-models/rename` (other; needs manage-models) | mirrorwall/ui.py:247 | test_image_inventory, test_image_studio | console API on FastAPI (7) |  |  |  |
| `weightroom POST /oauth/consent` | `POST /oauth/consent` (other) | weightroom/sso_views.py:187 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom POST /oauth/end-session` | `POST /oauth/end-session` (page, redirect) | weightroom/sso_views.py:237 | test_parity_characterisation, test_sso_issuer | React page (11) |  |  |  |
| `weightroom POST /oauth/revoke` | `POST /oauth/revoke` (JSON) | weightroom/sso_views.py:283 | test_sso | console API on FastAPI (7) |  |  |  |
| `weightroom POST /oauth/sign-in` | `POST /oauth/sign-in` (redirect) | weightroom/sso_views.py:198 | test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom POST /oauth/token` | `POST /oauth/token` (JSON) | weightroom/sso_views.py:283 | test_sso, test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom POST /oauth/userinfo` | `POST /oauth/userinfo` (JSON) | weightroom/sso_views.py:283 | test_sso, test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom POST /owg/account/{rest:path}` | `POST /owg/account/{rest:path}` (JSON) | weightroom/sso_views.py:283 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom POST /owg/sso/challenges/{rest:path}` | `POST /owg/sso/challenges/{rest:path}` (JSON) | weightroom/sso_views.py:283 | test_sso, test_sso_issuer | console API on FastAPI (7) |  |  |  |
| `weightroom POST /pair` | `POST /pair` (JSON) | weightroom/app.py:4844 | test_paired_json, test_pairing | console API on FastAPI (7) |  |  |  |
| `weightroom POST /reliability` | `POST /reliability` (redirect) | weightroom/app.py:5688 | test_alert_guidance, test_console_pages, test_database_consolidation +6 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /requests/unlogged/stop` | `POST /requests/unlogged/stop` (redirect) | weightroom/app.py:1820 | test_console_browser | console API on FastAPI (7) |  |  |  |
| `weightroom POST /requests/{number:int}/feedback` | `POST /requests/{number:int}/feedback` (redirect) | weightroom/app.py:1827 | test_reliability | console API on FastAPI (7) |  |  |  |
| `weightroom POST /requests/{number:int}/stop` | `POST /requests/{number:int}/stop` (redirect) | weightroom/app.py:1812 | test_console_browser, test_weightroom | console API on FastAPI (7) |  |  |  |
| `weightroom POST /responses/{identifier}` | `POST /responses/{identifier}` (page, JSON, redirect, file) | weightroom/response_views.py:115 | test_parity_characterisation, test_response_storage, test_responses +2 | React page (11) |  |  |  |
| `weightroom POST /settings/alerts/credentials/{kind}` | `POST /settings/alerts/credentials/{kind}` (redirect) | weightroom/notification_views.py:40 | test_setting_notifications | console API on FastAPI (7) |  |  |  |
| `weightroom POST /settings/alerts/test/{channel}` | `POST /settings/alerts/test/{channel}` (redirect) | weightroom/notification_views.py:68 | test_setting_notifications | console API on FastAPI (7) |  |  |  |
| `weightroom POST /settings/downloads/{machine}/credentials/{kind}` | `POST /settings/downloads/{machine}/credentials/{kind}` (redirect; needs manage-settings) | weightroom/download_views.py:32 | test_front_artifacts, test_setting_downloads | console API on FastAPI (7) |  |  |  |
| `weightroom POST /settings/model-files` | `POST /settings/model-files` (page, redirect; needs manage-settings) | weightroom/app.py:4597 | test_file_index, test_file_library, test_front_artifacts +2 | React page (11) |  |  |  |
| `weightroom POST /settings/retention/prune-log` | `POST /settings/retention/prune-log` (page, redirect; needs manage-settings) | weightroom/app.py:3638 | test_event_log_prune | React page (11) |  |  |  |
| `weightroom POST /settings/{program}` | `POST /settings/{program}` (page, redirect) | weightroom/app.py:5054 | test_alerts, test_app, test_backups +76 | React page (11) |  |  |  |
| `weightroom POST /sign-in` | `POST /sign-in` (page, redirect) | weightroom/app.py:1442 | test_app, test_app_view, test_console_browser +17 | React page (11) |  |  |  |
| `weightroom POST /sign-out` | `POST /sign-out` (redirect) | weightroom/app.py:1489 | test_app, test_batch_history, test_benchmark_run_browser +13 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /soundroom-api/{action:path}` | `POST /soundroom-api/{action:path}` (JSON; needs unlogged) | soundroom/ui.py:96 | test_account_settings, test_audio_translations, test_audio_translations_browser +4 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /soundroom-models` | `POST /soundroom-models` (other; needs manage-models) | soundroom/ui.py:184 | test_audio_install_targets, test_audio_model_install_browser, test_audio_models_browser +3 | console API on FastAPI (7) |  |  |  |
| `weightroom POST /telemetry/nodes/{name}/wake` | `POST /telemetry/nodes/{name}/wake` (redirect) | weightroom/app.py:6714 | test_machine_telemetry, test_telemetry_workspace | console API on FastAPI (7) |  |  |  |
| `weightroom POST /tools/credentials/web_search_key` | `POST /tools/credentials/web_search_key` (redirect; needs superuser) | weightroom/remote_views.py:85 | test_parity_characterisation | console API on FastAPI (7) |  |  |  |
| `weightroom POST /video-api/{action:path}` | `POST /video-api/{action:path}` (JSON; needs unlogged) | mirrorwall/ui.py:88 | test_video_pages | console API on FastAPI (7) |  |  |  |
| `weightroom POST /video-models` | `POST /video-models` (other; needs manage-models) | mirrorwall/ui.py:221 | test_video_pages | console API on FastAPI (7) |  |  |  |
| `weightroom POST /video-models/check` | `POST /video-models/check` (other; needs manage-models) | mirrorwall/ui.py:262 | test_video_pages | console API on FastAPI (7) |  |  |  |
| `weightroom POST /video-models/rename` | `POST /video-models/rename` (other; needs manage-models) | mirrorwall/ui.py:247 | test_image_inventory | console API on FastAPI (7) |  |  |  |
| `weightroom POST /voice/browser/sessions` | `POST /voice/browser/sessions` (JSON) | weightroom/app.py:3868 | test_voice_admin, test_voice_studio | console API on FastAPI (7) |  |  |  |
| `weightroom POST /wake` | `POST /wake` (redirect; needs front-wake) | weightroom/app.py:1678 | test_machine_telemetry, test_node_lifecycle, test_schedule_wake +5 | console API on FastAPI (7) |  |  |  |
| `weightroom WS /voice/browser/sessions/{sid}/stream` | `WS /voice/browser/sessions/{sid}/stream` (websocket) | weightroom/app.py:3887 | test_host_settings, test_voice_admin | console API on FastAPI (7) |  |  |  |

## Settings

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `setting account.notify_email` | `account.notify_email`: My notification email | loadcoach/setting_catalog.py (account) | test_setting_catalog, test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting account.notify_email_enabled` | `account.notify_email_enabled`: Email my notices | loadcoach/setting_catalog.py (account) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting account.notify_ntfy_enabled` | `account.notify_ntfy_enabled`: Send my notices to ntfy | loadcoach/setting_catalog.py (account) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting account.notify_ntfy_token` | `account.notify_ntfy_token`: My ntfy token | loadcoach/setting_catalog.py (account) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting account.notify_ntfy_topic` | `account.notify_ntfy_topic`: My ntfy topic | loadcoach/setting_catalog.py (account) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting account.notify_ntfy_url` | `account.notify_ntfy_url`: My ntfy server | loadcoach/setting_catalog.py (account) | test_setting_catalog, test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting account.notify_operational` | `account.notify_operational`: Include operational alerts | loadcoach/setting_catalog.py (account) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.auto_qualify` | `loadcoach.auto_qualify`: Re-qualify image and video models when idle | loadcoach/setting_catalog.py (nodes) | test_qualification | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.batch_keep_days` | `loadcoach.batch_keep_days`: Batch retention | loadcoach/setting_catalog.py (retention) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.card_margin` | `loadcoach.card_margin`: GPU memory headroom | loadcoach/setting_catalog.py (nodes) | test_benchmark_server_cleanup, test_compute_nodes_browser, test_context +2 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.civitai_token` | `loadcoach.civitai_token`: Civitai token | loadcoach/setting_catalog.py (downloads) | test_front_artifacts, test_setting_downloads | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.civitai_token_file` | `loadcoach.civitai_token_file`: Civitai token file | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.cpu_idle_minutes` | `loadcoach.cpu_idle_minutes`: CPU model idle timeout | loadcoach/setting_catalog.py (nodes) | test_cpu_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.data` | `loadcoach.data`: Data | loadcoach/setting_catalog.py (machine) | fake_llama_server, front_helpers, model_form +214 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.databases` | `loadcoach.databases`: Databases | loadcoach/setting_catalog.py (machine) | test_alembic_history, test_alerts, test_audio_model_install_browser +21 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.disable_ram_offload` | `loadcoach.disable_ram_offload`: Disable RAM offload | loadcoach/setting_catalog.py (nodes) | test_app, test_cpu_admission, test_cpu_benchmarks +2 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.disabled_gpus` | `loadcoach.disabled_gpus`: Disabled gpus | loadcoach/setting_catalog.py (machine) | test_cards, test_gpu_inventory, test_integrated_gpus +3 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.downloads_at_once` | `loadcoach.downloads_at_once`: Downloads at once | loadcoach/setting_catalog.py (downloads) | test_setting_downloads | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.engine_gpus` | `loadcoach.engine_gpus`: Engine gpus | loadcoach/setting_catalog.py (machine) | test_gpu_inventory, test_integrated_gpus, test_setting_catalog | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.engines` | `loadcoach.engines`: Engines | loadcoach/setting_catalog.py (machine) | test_api_guide, test_audio_model_install_browser, test_audio_models_browser +50 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.former_machine_name` | `loadcoach.former_machine_name`: Former machine name | loadcoach/setting_catalog.py (machine) | test_node_choice, test_suite_settings | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.front` | `loadcoach.front`: Control node URL | loadcoach/setting_catalog.py (machine) | benchmark_clients, front_helpers, test_account_settings +161 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.front_tls_name` | `loadcoach.front_tls_name`: Control node certificate name | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.gpu_host_ram_mib` | `loadcoach.gpu_host_ram_mib`: Host RAM per GPU model | loadcoach/setting_catalog.py (nodes) | test_cpu_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.gpus` | `loadcoach.gpus`: Gpus | loadcoach/setting_catalog.py (machine) | fingerprint_samples, model_form, test_account_settings +77 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.host` | `loadcoach.host`: Host | loadcoach/setting_catalog.py (machine) | api_shapes, chat_clients, conftest +81 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.host_ram_headroom_mib` | `loadcoach.host_ram_headroom_mib`: Host RAM headroom | loadcoach/setting_catalog.py (nodes) | test_compute_nodes_browser, test_cpu_admission, test_engine_resources +2 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.host_ram_limit_mib` | `loadcoach.host_ram_limit_mib`: Host RAM limit | loadcoach/setting_catalog.py (nodes) | test_cpu_admission, test_cpu_benchmarks, test_embedding_benchmarks +3 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.hub_token` | `loadcoach.hub_token`: Hugging Face token | loadcoach/setting_catalog.py (downloads) | test_front_artifacts, test_setting_downloads | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.hub_token_file` | `loadcoach.hub_token_file`: Hub token file | loadcoach/setting_catalog.py (machine) | test_app | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.keep_days` | `loadcoach.keep_days`: Event retention | loadcoach/setting_catalog.py (retention) | test_app, test_batch_history, test_deferred_pages +11 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.keep_text` | `loadcoach.keep_text`: Request text retention | loadcoach/setting_catalog.py (retention) | test_app, test_compute_nodes_browser, test_database_migration +10 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.llama_server` | `loadcoach.llama_server`: Llama server | loadcoach/setting_catalog.py (machine) | fake_llama_server, test_app, test_cards +20 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.load_timeout` | `loadcoach.load_timeout`: Model load timeout | loadcoach/setting_catalog.py (requests) | test_engine_resources, test_settings_history | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.machine_key_file` | `loadcoach.machine_key_file`: Machine key file | loadcoach/setting_catalog.py (machine) | front_helpers, test_app, test_audio_model_install_browser +43 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.machine_name` | `loadcoach.machine_name`: Machine name | loadcoach/setting_catalog.py (machine) | test_database_console, test_installer, test_media_loadouts +6 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.max_estimated_wait` | `loadcoach.max_estimated_wait`: Estimated wait limit | loadcoach/setting_catalog.py (requests) | test_benchmarks, test_wait_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.max_loaded_models` | `loadcoach.max_loaded_models`: Maximum loaded models | loadcoach/setting_catalog.py (requests) | test_setting_admission, test_soundroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.max_queue` | `loadcoach.max_queue`: Maximum queued requests | loadcoach/setting_catalog.py (requests) | test_setting_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.max_wait` | `loadcoach.max_wait`: Queue wait limit | loadcoach/setting_catalog.py (requests) | test_app, test_cards, test_context +8 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.model_defaults` | `loadcoach.model_defaults`: Inherited loading flags | loadcoach/setting_catalog.py (nodes) | test_app, test_compute_nodes_browser, test_model_order +4 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.model_idle_minutes` | `loadcoach.model_idle_minutes`: GPU model idle timeout | loadcoach/setting_catalog.py (nodes) | test_app, test_cards, test_context +5 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.models` | `loadcoach.models`: Models | loadcoach/setting_catalog.py (machine) | fake_hub, fake_llama_server, fingerprint_samples +210 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.models_folder` | `loadcoach.models_folder`: Model storage | loadcoach/setting_catalog.py (general) | test_app, test_audio_model_install_browser, test_compute_nodes_browser +8 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.models_storage_folder` | `loadcoach.models_storage_folder`: Former second model folder | loadcoach/setting_catalog.py (general) | test_app, test_audio_model_install_browser, test_compute_nodes_browser +7 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.nvidia_smi` | `loadcoach.nvidia_smi`: Nvidia smi | loadcoach/setting_catalog.py (machine) | conftest, front_helpers, test_alerts +29 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.places` | `loadcoach.places`: Places | loadcoach/setting_catalog.py (machine) | test_app, test_audio_model_install_browser, test_cpu_admission +21 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.plain_hosts` | `loadcoach.plain_hosts`: Plain HTTP addresses | loadcoach/setting_catalog.py (machine) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.port` | `loadcoach.port`: Port | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, front_helpers +49 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.storage_mount` | `loadcoach.storage_mount`: Model storage mounted here | loadcoach/setting_catalog.py (general) | test_app, test_file_library, test_nas_mount +1 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.tls_cert_dir` | `loadcoach.tls_cert_dir`: TLS certificate folder | loadcoach/setting_catalog.py (machine) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.tls_client_names` | `loadcoach.tls_client_names`: Allowed client certificates | loadcoach/setting_catalog.py (machine) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.tls_host` | `loadcoach.tls_host`: TLS address | loadcoach/setting_catalog.py (machine) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.toollocker_runs_on_front` | `loadcoach.toollocker_runs_on_front`: ToolLocker runs on control node | loadcoach/setting_catalog.py (machine) | test_front_toollocker, test_node_choice | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting loadcoach.unlogged` | `loadcoach.unlogged`: Allow requests without logs | loadcoach/setting_catalog.py (security) | test_app, test_chat_controls, test_console_browser +12 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting machines.wake_address` | `machines.wake_address`: Wake broadcast address | loadcoach/setting_catalog.py (nodes) | test_machines, test_pairing, test_schedule_wake +8 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting machines.wake_mac` | `machines.wake_mac`: Wake MAC address | loadcoach/setting_catalog.py (nodes) | test_front_toollocker, test_host_settings, test_machines +15 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.busy_gpu` | `spotter.busy_gpu`: GPU activity threshold | loadcoach/setting_catalog.py (nodes) | test_spotter | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.busy_processor` | `spotter.busy_processor`: CPU activity threshold | loadcoach/setting_catalog.py (nodes) | test_spotter | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.component_versions_every` | `spotter.component_versions_every`: Component version check interval | loadcoach/setting_catalog.py (alerts) | test_component_versions, test_settings, test_spotter | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.compute` | `spotter.compute`: Compute | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, front_helpers +149 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.data` | `spotter.data`: Data | loadcoach/setting_catalog.py (machine) | fake_llama_server, front_helpers, model_form +214 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.databases` | `spotter.databases`: Databases | loadcoach/setting_catalog.py (machine) | test_alembic_history, test_alerts, test_audio_model_install_browser +21 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.disks` | `spotter.disks`: Watched disk paths | loadcoach/setting_catalog.py (nodes) | test_audio_model_install_browser, test_file_library, test_integrated_gpus +8 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.files_every` | `spotter.files_every`: Check model files every | loadcoach/setting_catalog.py (retention) | test_compute_nodes_browser, test_file_index | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.host` | `spotter.host`: Host | loadcoach/setting_catalog.py (machine) | api_shapes, chat_clients, conftest +81 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.keep_days` | `spotter.keep_days`: Telemetry retention | loadcoach/setting_catalog.py (retention) | test_app, test_batch_history, test_deferred_pages +11 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.loadcoach` | `spotter.loadcoach`: Loadcoach | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, conftest +260 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.machine_key_file` | `spotter.machine_key_file`: Machine key file | loadcoach/setting_catalog.py (machine) | front_helpers, test_app, test_audio_model_install_browser +43 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.machine_name` | `spotter.machine_name`: Machine name | loadcoach/setting_catalog.py (machine) | test_database_console, test_installer, test_media_loadouts +6 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.places` | `spotter.places`: Places | loadcoach/setting_catalog.py (machine) | test_app, test_audio_model_install_browser, test_cpu_admission +21 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.plain_hosts` | `spotter.plain_hosts`: Plain HTTP addresses | loadcoach/setting_catalog.py (machine) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.port` | `spotter.port`: Port | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, front_helpers +49 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.sample_every` | `spotter.sample_every`: Sampling interval | loadcoach/setting_catalog.py (alerts) | test_compute_nodes_browser, test_settings, test_settings_machine +1 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.services` | `spotter.services`: Services | loadcoach/setting_catalog.py (machine) | fingerprint_samples, test_account_designs, test_alert_guidance +48 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.sleep_after` | `spotter.sleep_after`: Sleep after idle | loadcoach/setting_catalog.py (nodes) | test_app, test_compute_nodes_browser, test_host_settings +2 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.system_services` | `spotter.system_services`: System services | loadcoach/setting_catalog.py (machine) | test_spotter, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.tls_cert_dir` | `spotter.tls_cert_dir`: TLS certificate folder | loadcoach/setting_catalog.py (machine) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.tls_client_names` | `spotter.tls_client_names`: Allowed client certificates | loadcoach/setting_catalog.py (machine) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.tls_host` | `spotter.tls_host`: TLS address | loadcoach/setting_catalog.py (machine) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting spotter.turnstile_notice` | `spotter.turnstile_notice`: Turnstile notice | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.call_timeout` | `toollocker.call_timeout`: Tool call timeout | loadcoach/setting_catalog.py (tools) | test_console_pages, test_console_polish, test_front_toollocker +4 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.databases` | `toollocker.databases`: Databases | loadcoach/setting_catalog.py (machine) | test_alembic_history, test_alerts, test_audio_model_install_browser +21 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.docs_url` | `toollocker.docs_url`: Documentation console URL | loadcoach/setting_catalog.py (machine) | test_docs_tools | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.extraction_url` | `toollocker.extraction_url`: Extraction url | loadcoach/setting_catalog.py (machine) | test_setting_remote_mcp | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.front` | `toollocker.front`: Front | loadcoach/setting_catalog.py (machine) | benchmark_clients, front_helpers, test_account_settings +161 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.host` | `toollocker.host`: Host | loadcoach/setting_catalog.py (machine) | api_shapes, chat_clients, conftest +81 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.loadcoach` | `toollocker.loadcoach`: Loadcoach | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, conftest +260 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.machine_key_file` | `toollocker.machine_key_file`: Machine key file | loadcoach/setting_catalog.py (machine) | front_helpers, test_app, test_audio_model_install_browser +43 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.port` | `toollocker.port`: Port | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, front_helpers +49 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.remote_server_key` | `toollocker.remote_server_key`: Remote MCP server key | loadcoach/setting_catalog.py (tools) | test_setting_remote_mcp | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.remote_servers` | `toollocker.remote_servers`: Remote MCP servers | loadcoach/setting_catalog.py (tools) | test_setting_catalog, test_setting_remote_mcp | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.servers` | `toollocker.servers`: Servers | loadcoach/setting_catalog.py (machine) | test_app, test_batches, test_benchmark_server_cleanup +36 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.tool_levels` | `toollocker.tool_levels`: Tool access levels | loadcoach/setting_catalog.py (tools) | test_setting_catalog, test_tool_access_pages, test_toollocker | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.toolsets` | `toollocker.toolsets`: Tool collections | loadcoach/setting_catalog.py (tools) | test_console_pages, test_response_mcp, test_setting_catalog +4 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.web_search_key` | `toollocker.web_search_key`: Brave Search API key | loadcoach/setting_catalog.py (tools) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.web_search_provider` | `toollocker.web_search_provider`: Search provider | loadcoach/setting_catalog.py (tools) | test_toollocker | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting toollocker.web_searxng_url` | `toollocker.web_searxng_url`: SearXNG address | loadcoach/setting_catalog.py (tools) | test_setting_catalog, test_toollocker | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.allow_audio_generation` | `turnstile.allow_audio_generation`: Music and audio generation | loadcoach/setting_catalog.py (machine) | test_platform_services | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.allow_caller_to_specify_destination` | `turnstile.allow_caller_to_specify_destination`: Allow callers to choose the node | loadcoach/setting_catalog.py (requests) | test_node_choice | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.allow_classifiers` | `turnstile.allow_classifiers`: Classifiers | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.allow_image_generation` | `turnstile.allow_image_generation`: Image generation | loadcoach/setting_catalog.py (machine) | test_platform_services | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.allow_model_downloads` | `turnstile.allow_model_downloads`: Model downloads | loadcoach/setting_catalog.py (machine) | test_platform_services | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.allow_speech` | `turnstile.allow_speech`: Speech · TTS, STT and Voice | loadcoach/setting_catalog.py (machine) | test_platform_services, test_settings_workspace | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.allow_video_generation` | `turnstile.allow_video_generation`: Video generation | loadcoach/setting_catalog.py (machine) | test_video_api | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.allowance_mode` | `turnstile.allowance_mode`: Allowance policy | loadcoach/setting_catalog.py (allowances) | test_setting_spending | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.allowance_period` | `turnstile.allowance_period`: Allowance period | loadcoach/setting_catalog.py (allowances) | test_setting_spending | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.api_key_max_days` | `turnstile.api_key_max_days`: Maximum API key lifetime | loadcoach/setting_catalog.py (security) | test_setting_security | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.artifact_machine` | `turnstile.artifact_machine`: File download node | loadcoach/setting_catalog.py (general) | test_deferred_pages, test_file_inspector, test_file_library +3 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.auth_key_file` | `turnstile.auth_key_file`: Auth key file | loadcoach/setting_catalog.py (machine) | test_components, test_compute_nodes_browser, test_host_settings +5 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.batch_max_lines` | `turnstile.batch_max_lines`: Maximum batch requests | loadcoach/setting_catalog.py (requests) | test_setting_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.batch_max_mib` | `turnstile.batch_max_mib`: Maximum batch upload | loadcoach/setting_catalog.py (requests) | test_setting_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.batch_retry_seconds` | `turnstile.batch_retry_seconds`: Batch retry delay | loadcoach/setting_catalog.py (requests) | test_batch_history, test_hosted_front, test_setting_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.batch_tries` | `turnstile.batch_tries`: Batch cut-off attempts | loadcoach/setting_catalog.py (requests) | test_setting_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.busy_retry_seconds` | `turnstile.busy_retry_seconds`: Busy retry delay | loadcoach/setting_catalog.py (requests) | test_setting_requests, test_turnstile | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.component_versions_every` | `turnstile.component_versions_every`: Component version check interval | loadcoach/setting_catalog.py (alerts) | test_component_versions, test_settings, test_spotter | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.compute` | `turnstile.compute`: Compute | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, front_helpers +149 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.compute_offset` | `turnstile.compute_offset`: Compute offset | loadcoach/setting_catalog.py (machine) | test_turnstile | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.data` | `turnstile.data`: Data | loadcoach/setting_catalog.py (machine) | fake_llama_server, front_helpers, model_form +214 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.databases` | `turnstile.databases`: Databases | loadcoach/setting_catalog.py (machine) | test_alembic_history, test_alerts, test_audio_model_install_browser +21 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.files_every` | `turnstile.files_every`: Check model files every | loadcoach/setting_catalog.py (retention) | test_compute_nodes_browser, test_file_index | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.groups` | `turnstile.groups`: Groups | loadcoach/setting_catalog.py (machine) | front_helpers, test_alert_guidance, test_alerts +101 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.host` | `turnstile.host`: Host | loadcoach/setting_catalog.py (machine) | api_shapes, chat_clients, conftest +81 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.hosted_keys` | `turnstile.hosted_keys`: Hosted keys | loadcoach/setting_catalog.py (machine) | front_helpers, test_app | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.image_adult_previews` | `turnstile.image_adult_previews`: Image adult previews | loadcoach/setting_catalog.py (machine) | test_mirrorwall, test_model_image_settings, test_settings | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.keep_console_settings_on_front` | `turnstile.keep_console_settings_on_front`: Keep console settings on control node | loadcoach/setting_catalog.py (machine) | test_database_console, test_default_node_inventory, test_docs_tools +10 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.keep_days` | `turnstile.keep_days`: Event log retention | loadcoach/setting_catalog.py (retention) | test_app, test_batch_history, test_deferred_pages +11 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.machine_key_file` | `turnstile.machine_key_file`: Machine key file | loadcoach/setting_catalog.py (machine) | front_helpers, test_app, test_audio_model_install_browser +43 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.machines` | `turnstile.machines`: Machines | loadcoach/setting_catalog.py (machine) | conftest, front_helpers, test_alerts +65 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.machines_poll_seconds` | `turnstile.machines_poll_seconds`: Node polling interval | loadcoach/setting_catalog.py (requests) | test_components, test_compute_nodes_browser, test_inference_engines +4 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.max_in_flight` | `turnstile.max_in_flight`: Maximum in-flight requests | loadcoach/setting_catalog.py (requests) | test_setting_requests, test_settings_restart, test_turnstile | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.models_folder` | `turnstile.models_folder`: Model storage | loadcoach/setting_catalog.py (general) | test_app, test_audio_model_install_browser, test_compute_nodes_browser +8 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.models_storage_folder` | `turnstile.models_storage_folder`: Former second model folder | loadcoach/setting_catalog.py (general) | test_app, test_audio_model_install_browser, test_compute_nodes_browser +7 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.node_ca_password_file` | `turnstile.node_ca_password_file`: Node certificate provisioner password file | loadcoach/setting_catalog.py (security) | test_node_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.node_ca_provisioner` | `turnstile.node_ca_provisioner`: Node certificate provisioner | loadcoach/setting_catalog.py (security) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.node_ca_url` | `turnstile.node_ca_url`: Certificate authority | loadcoach/setting_catalog.py (security) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.password_min_length` | `turnstile.password_min_length`: Minimum password length | loadcoach/setting_catalog.py (security) | test_setting_security | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.plain_hosts` | `turnstile.plain_hosts`: Plain HTTP addresses | loadcoach/setting_catalog.py (security) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.plugins_dir` | `turnstile.plugins_dir`: Plugins dir | loadcoach/setting_catalog.py (machine) | test_database_migration, test_plugin_turnstile, test_postgresql +1 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.ports` | `turnstile.ports`: Ports | loadcoach/setting_catalog.py (machine) | front_helpers, test_control_node_image, test_front_toollocker +13 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.preferred_voice_node` | `turnstile.preferred_voice_node`: Preferred voice node | loadcoach/setting_catalog.py (voice) | test_settings_history | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.proxy_unsafe_per_minute` | `turnstile.proxy_unsafe_per_minute`: Changes per key per minute through a proxy | loadcoach/setting_catalog.py (security) | test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.response_keep_days` | `turnstile.response_keep_days`: Stored Responses retention | loadcoach/setting_catalog.py (retention) | test_setting_catalog | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.response_max_tool_calls` | `turnstile.response_max_tool_calls`: Tool calls per turn | loadcoach/setting_catalog.py (tools) | test_tool_chat, test_tool_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.response_max_tool_seconds` | `turnstile.response_max_tool_seconds`: Tool turn time limit | loadcoach/setting_catalog.py (tools) | test_tool_chat, test_tool_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.role_fast_loaded_bonus` | `turnstile.role_fast_loaded_bonus`: Default fast loaded-model bonus | loadcoach/setting_catalog.py (requests) | test_setting_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.role_loaded_bonus` | `turnstile.role_loaded_bonus`: Default loaded-model bonus | loadcoach/setting_catalog.py (requests) | test_setting_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.role_tries` | `turnstile.role_tries`: Role candidate attempts | loadcoach/setting_catalog.py (requests) | test_setting_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.role_unknown_load` | `turnstile.role_unknown_load`: Unmeasured load time | loadcoach/setting_catalog.py (requests) | test_setting_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.role_unknown_speed` | `turnstile.role_unknown_speed`: Unmeasured output speed | loadcoach/setting_catalog.py (requests) | test_setting_admission | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.session_idle_hours` | `turnstile.session_idle_hours`: Idle session expiry | loadcoach/setting_catalog.py (security) | test_setting_security | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sign_in_lockout_minutes` | `turnstile.sign_in_lockout_minutes`: Sign-in lockout duration | loadcoach/setting_catalog.py (security) | test_setting_security | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sign_in_max_failures` | `turnstile.sign_in_max_failures`: Sign-in failures before lockout | loadcoach/setting_catalog.py (security) | test_setting_security, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sign_in_window_minutes` | `turnstile.sign_in_window_minutes`: Sign-in failure window | loadcoach/setting_catalog.py (security) | test_setting_security | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sso_access_minutes` | `turnstile.sso_access_minutes`: Access token lifetime | loadcoach/setting_catalog.py (security) | test_sso, test_sso_issuer | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sso_console_address` | `turnstile.sso_console_address`: Console address | loadcoach/setting_catalog.py (security) | test_setting_catalog, test_sso, test_sso_issuer | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sso_console_description` | `turnstile.sso_console_description`: Console description in app lists | loadcoach/setting_catalog.py (security) | test_sso | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sso_console_home` | `turnstile.sso_console_home`: Console home in app lists | loadcoach/setting_catalog.py (security) | test_setting_catalog, test_sso | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sso_console_icon` | `turnstile.sso_console_icon`: Console icon in app lists | loadcoach/setting_catalog.py (security) | test_setting_catalog, test_sso | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sso_console_title` | `turnstile.sso_console_title`: Console title in app lists | loadcoach/setting_catalog.py (security) | test_sso | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sso_issuer` | `turnstile.sso_issuer`: Issuer address | loadcoach/setting_catalog.py (security) | test_postgresql, test_setting_catalog, test_setting_remote_mcp +2 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sso_sign_in_page` | `turnstile.sso_sign_in_page`: Sign-in page | loadcoach/setting_catalog.py (security) | test_setting_catalog, test_sso_issuer | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.sso_sign_in_page_health` | `turnstile.sso_sign_in_page_health`: Sign-in page health check | loadcoach/setting_catalog.py (security) | test_setting_catalog, test_sso_issuer | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.tls_cert_dir` | `turnstile.tls_cert_dir`: TLS certificate folder | loadcoach/setting_catalog.py (security) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.tls_client_names` | `turnstile.tls_client_names`: Allowed client certificates | loadcoach/setting_catalog.py (security) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.tls_host` | `turnstile.tls_host`: TLS address | loadcoach/setting_catalog.py (security) | test_node_tls, test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.tls_hosts` | `turnstile.tls_hosts`: TLS addresses | loadcoach/setting_catalog.py (security) | test_node_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.tls_ports` | `turnstile.tls_ports`: TLS ports | loadcoach/setting_catalog.py (security) | test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.tls_proxy_names` | `turnstile.tls_proxy_names`: Trusted reverse proxies | loadcoach/setting_catalog.py (security) | test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.tls_require_client_certificate` | `turnstile.tls_require_client_certificate`: Require client certificates | loadcoach/setting_catalog.py (security) | test_turnstile_tls | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.toollocker_url` | `turnstile.toollocker_url`: Toollocker url | loadcoach/setting_catalog.py (machine) | test_default_node_inventory, test_docs_tools, test_front_toollocker +6 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.voice_port` | `turnstile.voice_port`: Voice port | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.wait` | `turnstile.wait`: Wait for a node | loadcoach/setting_catalog.py (requests) | fake_tool_server, front_helpers, test_app +67 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.wake_address` | `turnstile.wake_address`: Wake address | loadcoach/setting_catalog.py (machine) | test_machines, test_pairing, test_schedule_wake +8 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting turnstile.wake_mac` | `turnstile.wake_mac`: Wake mac | loadcoach/setting_catalog.py (machine) | test_front_toollocker, test_host_settings, test_machines +15 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.compute` | `voice.compute`: Compute | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, front_helpers +149 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.data` | `voice.data`: Data | loadcoach/setting_catalog.py (machine) | fake_llama_server, front_helpers, model_form +214 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.greetings` | `voice.greetings`: Greetings | loadcoach/setting_catalog.py (machine) | test_setting_catalog, test_voice_admin, test_voice_admin_workspace +2 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.hold_after_last_call` | `voice.hold_after_last_call`: Hold after the last call | loadcoach/setting_catalog.py (voice) | test_parity_jobs, test_voice | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.hold_every` | `voice.hold_every`: Renew model hold every | loadcoach/setting_catalog.py (voice) | test_parity_jobs, test_voice | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.hold_seconds` | `voice.hold_seconds`: Model hold duration | loadcoach/setting_catalog.py (voice) | test_observability | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.host` | `voice.host`: Host | loadcoach/setting_catalog.py (machine) | api_shapes, chat_clients, conftest +81 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.idle_seconds` | `voice.idle_seconds`: Idle session timeout | loadcoach/setting_catalog.py (voice) | test_host_settings, test_settings, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.key_file` | `voice.key_file`: Key file | loadcoach/setting_catalog.py (machine) | plugin_helpers, test_app_view, test_classifiers +35 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.machine_key_file` | `voice.machine_key_file`: Machine key file | loadcoach/setting_catalog.py (machine) | front_helpers, test_app, test_audio_model_install_browser +43 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.max_active_sessions` | `voice.max_active_sessions`: Active sessions | loadcoach/setting_catalog.py (voice) | test_setting_catalog, test_voice, test_voice_language_options +1 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.max_session_minutes` | `voice.max_session_minutes`: Session duration limit | loadcoach/setting_catalog.py (voice) | test_parity_characterisation, test_parity_jobs | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.max_starting_sessions` | `voice.max_starting_sessions`: Starting sessions | loadcoach/setting_catalog.py (voice) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.model_parallel` | `voice.model_parallel`: Model request capacity | loadcoach/setting_catalog.py (voice) | test_settings | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.observability_enabled` | `voice.observability_enabled`: Observability enabled | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.observability_export_url` | `voice.observability_export_url`: Observability export url | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.port` | `voice.port`: Port | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, front_helpers +49 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.profiles` | `voice.profiles`: Profiles | loadcoach/setting_catalog.py (machine) | test_database_migration, test_image_runtime_comparison, test_model_image_settings_browser +23 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.profiles.default.max_context_tokens` | `voice.profiles.default.max_context_tokens`: Context limit | loadcoach/setting_catalog.py (voice) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.profiles.default.max_output_tokens` | `voice.profiles.default.max_output_tokens`: Output limit | loadcoach/setting_catalog.py (voice) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.profiles.default.model` | `voice.profiles.default.model`: Model | loadcoach/setting_catalog.py (voice) | test_parity_characterisation, test_voice_admin_workspace, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.profiles.default.modes` | `voice.profiles.default.modes`: Conversation modes | loadcoach/setting_catalog.py (voice) | test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.profiles.default.speaker` | `voice.profiles.default.speaker`: Speaker | loadcoach/setting_catalog.py (voice) | test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.profiles.default.system_prompt` | `voice.profiles.default.system_prompt`: Instructions | loadcoach/setting_catalog.py (voice) | test_parity_characterisation, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.recognition` | `voice.recognition`: Recognition | loadcoach/setting_catalog.py (machine) | test_classifiers, test_setting_voice_tuning, test_settings_machine +3 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.recognition.decoding_method` | `voice.recognition.decoding_method`: Decoding method | loadcoach/setting_catalog.py (voice) | test_setting_voice_tuning | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.recognition.max_active_paths` | `voice.recognition.max_active_paths`: Active recognition paths | loadcoach/setting_catalog.py (voice) | test_setting_voice_tuning | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.recognition.max_utterance_seconds` | `voice.recognition.max_utterance_seconds`: Maximum utterance | loadcoach/setting_catalog.py (voice) | test_setting_voice_tuning | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.recognition.threads` | `voice.recognition.threads`: Recognition threads | loadcoach/setting_catalog.py (voice) | test_setting_voice_tuning, test_settings_machine | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.recognition.trailing_silence_ms` | `voice.recognition.trailing_silence_ms`: End-of-turn silence | loadcoach/setting_catalog.py (voice) | test_setting_voice_tuning | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.speech_threshold` | `voice.speech_threshold`: Speech detection threshold | loadcoach/setting_catalog.py (voice) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.synthesis` | `voice.synthesis`: Synthesis | loadcoach/setting_catalog.py (machine) | test_audio_model_install_browser, test_parity_characterisation, test_setting_voice_tuning +7 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.synthesis.speaker` | `voice.synthesis.speaker`: Default synthesis speaker | loadcoach/setting_catalog.py (voice) | test_setting_voice_tuning | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.synthesis.threads` | `voice.synthesis.threads`: Synthesis threads | loadcoach/setting_catalog.py (voice) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice.synthesis.workers` | `voice.synthesis.workers`: Synthesis workers | loadcoach/setting_catalog.py (voice) | test_setting_voice_tuning | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.browser_key_file` | `voice-gateway.browser_key_file`: Browser key file | loadcoach/setting_catalog.py (machine) | test_voice_gateway | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.context_key_file` | `voice-gateway.context_key_file`: Context key file | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.conversations_url` | `voice-gateway.conversations_url`: Conversations url | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.data` | `voice-gateway.data`: Data | loadcoach/setting_catalog.py (machine) | fake_llama_server, front_helpers, model_form +214 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.desktop_host` | `voice-gateway.desktop_host`: Desktop host | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.desktop_port` | `voice-gateway.desktop_port`: Desktop port | loadcoach/setting_catalog.py (machine) | test_voice_admin, test_voice_gateway, test_voice_latency +1 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.hermes` | `voice-gateway.hermes`: Hermes | loadcoach/setting_catalog.py (machine) | plugin_helpers, test_backups, test_chat_controls +28 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.hermes.search_url` | `voice-gateway.hermes.search_url`: Hermes search URL | loadcoach/setting_catalog.py (voice) | test_setting_catalog, test_setting_hermes | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.hermes.toolsets` | `voice-gateway.hermes.toolsets`: Hermes toolsets | loadcoach/setting_catalog.py (voice) | test_setting_catalog, test_setting_hermes, test_setting_site | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.hermes_context_tokens` | `voice-gateway.hermes_context_tokens`: Context limit | loadcoach/setting_catalog.py (voice) | test_voice_hermes, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.hermes_max_output_tokens` | `voice-gateway.hermes_max_output_tokens`: Output limit | loadcoach/setting_catalog.py (voice) | test_voice_hermes, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.hermes_max_turns` | `voice-gateway.hermes_max_turns`: Agent turn limit | loadcoach/setting_catalog.py (voice) | test_voice_hermes, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.hermes_model` | `voice-gateway.hermes_model`: Model | loadcoach/setting_catalog.py (voice) | test_database_consolidation, test_voice_hermes, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.hermes_reasoning_effort` | `voice-gateway.hermes_reasoning_effort`: Reasoning effort | loadcoach/setting_catalog.py (voice) | test_plugin_reasoning, test_voice_hermes, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.hermes_system_prompt` | `voice-gateway.hermes_system_prompt`: Instructions | loadcoach/setting_catalog.py (voice) | test_voice_hermes, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.host` | `voice-gateway.host`: Host | loadcoach/setting_catalog.py (machine) | api_shapes, chat_clients, conftest +81 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.key_file` | `voice-gateway.key_file`: Key file | loadcoach/setting_catalog.py (machine) | plugin_helpers, test_app_view, test_classifiers +35 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.max_active_sessions` | `voice-gateway.max_active_sessions`: Active sessions | loadcoach/setting_catalog.py (voice) | test_setting_catalog, test_voice, test_voice_language_options +1 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.max_starting_sessions` | `voice-gateway.max_starting_sessions`: Starting sessions | loadcoach/setting_catalog.py (voice) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.modes` | `voice-gateway.modes`: Conversation modes | loadcoach/setting_catalog.py (voice) | test_app, test_docs_browser, test_parity_jobs +17 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.observability_enabled` | `voice-gateway.observability_enabled`: Observability enabled | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.observability_export_url` | `voice-gateway.observability_export_url`: Observability export url | loadcoach/setting_catalog.py (machine) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.origins` | `voice-gateway.origins`: Origins | loadcoach/setting_catalog.py (machine) | test_image_compare, test_sampler_comparison, test_setting_security +2 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.port` | `voice-gateway.port`: Port | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, front_helpers +49 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.profile` | `voice-gateway.profile`: Conversation profile | loadcoach/setting_catalog.py (voice) | plugin_helpers, test_audio_translations, test_backups +36 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.public_host` | `voice-gateway.public_host`: Public host | loadcoach/setting_catalog.py (machine) | test_voice_telephone | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.public_port` | `voice-gateway.public_port`: Public port | loadcoach/setting_catalog.py (machine) | test_suite_settings, test_voice_admin, test_voice_gateway +4 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.soundroom_profile` | `voice-gateway.soundroom_profile`: Audio model | loadcoach/setting_catalog.py (voice) | test_voice_gateway | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.startup_seconds` | `voice-gateway.startup_seconds`: Startup timeout | loadcoach/setting_catalog.py (voice) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.telephone` | `voice-gateway.telephone`: Telephone | loadcoach/setting_catalog.py (machine) | test_postgresql, test_schema_streams, test_setting_catalog +14 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.turnstile` | `voice-gateway.turnstile`: Turnstile | loadcoach/setting_catalog.py (machine) | benchmark_clients, front_helpers, plugin_helpers +146 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.twilio` | `voice-gateway.twilio`: Twilio | loadcoach/setting_catalog.py (machine) | test_settings, test_source_docs, test_twilio_api +5 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.voice` | `voice-gateway.voice`: Voice | loadcoach/setting_catalog.py (machine) | test_account_settings, test_api_guide, test_audio_install_targets +73 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting voice-gateway.voice_turnstile` | `voice-gateway.voice_turnstile`: Voice turnstile | loadcoach/setting_catalog.py (machine) | test_voice_admin, test_voice_phone_registration, test_voice_telephone_setup | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.alert_allowance_percent` | `weightroom.alert_allowance_percent`: Recorded allowance above | loadcoach/setting_catalog.py (alerts) | test_setting_notifications, test_setting_spending | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.alert_disk_free_percent` | `weightroom.alert_disk_free_percent`: Disk free below | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.alert_gpu_memory_percent` | `weightroom.alert_gpu_memory_percent`: GPU memory above | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.alert_gpu_temperature` | `weightroom.alert_gpu_temperature`: GPU temperature alert | loadcoach/setting_catalog.py (alerts) | test_alerts, test_compute_nodes_browser, test_front_tasks +1 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.alert_host_ram_percent` | `weightroom.alert_host_ram_percent`: Host RAM above | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.alert_media_free_percent` | `weightroom.alert_media_free_percent`: Media storage free below | loadcoach/setting_catalog.py (alerts) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.alert_node_offline_minutes` | `weightroom.alert_node_offline_minutes`: Node silent for | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.allow_audio_generation` | `weightroom.allow_audio_generation`: Music and audio generation | loadcoach/setting_catalog.py (general) | test_platform_services | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.allow_classifiers` | `weightroom.allow_classifiers`: Classifiers | loadcoach/setting_catalog.py (general) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.allow_image_generation` | `weightroom.allow_image_generation`: Image generation | loadcoach/setting_catalog.py (general) | test_platform_services | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.allow_model_downloads` | `weightroom.allow_model_downloads`: Model downloads | loadcoach/setting_catalog.py (general) | test_platform_services | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.allow_speech` | `weightroom.allow_speech`: Speech · TTS, STT and Voice | loadcoach/setting_catalog.py (general) | test_platform_services, test_settings_workspace | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.allow_video_generation` | `weightroom.allow_video_generation`: Video generation | loadcoach/setting_catalog.py (general) | test_video_api | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.audio_lyrics_model` | `weightroom.audio_lyrics_model`: Lyrics helper model | loadcoach/setting_catalog.py (audio) | test_settings_filters, test_soundroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.audio_music_model` | `weightroom.audio_music_model`: Music page model | loadcoach/setting_catalog.py (audio) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.audio_sound_model` | `weightroom.audio_sound_model`: Sounds page model | loadcoach/setting_catalog.py (audio) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.audio_speech_model` | `weightroom.audio_speech_model`: Voice generation model | loadcoach/setting_catalog.py (audio) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.audio_transcription_model` | `weightroom.audio_transcription_model`: Transcription model | loadcoach/setting_catalog.py (audio) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.audio_upload_mib` | `weightroom.audio_upload_mib`: Audio upload | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.backup_every` | `weightroom.backup_every`: Automatic control node backup | loadcoach/setting_catalog.py (retention) | test_setting_chat_retention | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.backup_retention` | `weightroom.backup_retention`: Backups to keep | loadcoach/setting_catalog.py (retention) | test_setting_catalog | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.backup_time` | `weightroom.backup_time`: Automatic backup time | loadcoach/setting_catalog.py (retention) | test_setting_catalog, test_setting_chat_retention | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.chat_keep_days` | `weightroom.chat_keep_days`: Conversation retention | loadcoach/setting_catalog.py (retention) | test_docs_help, test_docs_tools, test_setting_chat_retention | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.chat_max_file_mib` | `weightroom.chat_max_file_mib`: Each chat attachment | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.chat_max_files` | `weightroom.chat_max_files`: Chat attachments | loadcoach/setting_catalog.py (limits) | test_setting_limits, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.chat_max_text_kib` | `weightroom.chat_max_text_kib`: Extracted or attached text | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.chat_max_total_mib` | `weightroom.chat_max_total_mib`: All chat attachments | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.chat_model_url` | `weightroom.chat_model_url`: Chat model url | loadcoach/setting_catalog.py (machine) | test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.chunk_bytes` | `weightroom.chunk_bytes`: Chunk width | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.chunk_overlap_bytes` | `weightroom.chunk_overlap_bytes`: Chunk overlap | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.chunks_per_collection` | `weightroom.chunks_per_collection`: Chunks per collection | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.chunks_per_source` | `weightroom.chunks_per_source`: Chunks per source | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.collections_per_account` | `weightroom.collections_per_account`: Collections per account | loadcoach/setting_catalog.py (limits) | test_collection_pages, test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.compute` | `weightroom.compute`: Compute | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, front_helpers +149 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.data` | `weightroom.data`: Data | loadcoach/setting_catalog.py (machine) | fake_llama_server, front_helpers, model_form +214 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.databases` | `weightroom.databases`: Databases | loadcoach/setting_catalog.py (machine) | test_alembic_history, test_alerts, test_audio_model_install_browser +21 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.default_appearance` | `weightroom.default_appearance`: Default appearance | loadcoach/setting_catalog.py (general) | test_setting_site | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.default_chat_model` | `weightroom.default_chat_model`: Default chat model or role | loadcoach/setting_catalog.py (general) | test_setting_site | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.default_palette` | `weightroom.default_palette`: Default color palette | loadcoach/setting_catalog.py (general) | test_setting_site, test_suite_palettes | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.document_max_mib` | `weightroom.document_max_mib`: Source document | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.document_max_pages` | `weightroom.document_max_pages`: PDF pages | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.documents_per_collection` | `weightroom.documents_per_collection`: Documents per collection | loadcoach/setting_catalog.py (limits) | test_collection_pages, test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.door` | `weightroom.door`: Door | loadcoach/setting_catalog.py (machine) | benchmark_clients, front_helpers, test_app +45 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.extraction_max_mib` | `weightroom.extraction_max_mib`: Extraction image upload | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.groups` | `weightroom.groups`: Groups | loadcoach/setting_catalog.py (machine) | front_helpers, test_alert_guidance, test_alerts +101 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.host` | `weightroom.host`: Host | loadcoach/setting_catalog.py (machine) | api_shapes, chat_clients, conftest +81 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.image_max_megapixels` | `weightroom.image_max_megapixels`: Image pixels | loadcoach/setting_catalog.py (limits) | test_generation_canvas, test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.key_file` | `weightroom.key_file`: Key file | loadcoach/setting_catalog.py (machine) | plugin_helpers, test_app_view, test_classifiers +35 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.machines` | `weightroom.machines`: Machines | loadcoach/setting_catalog.py (machine) | conftest, front_helpers, test_alerts +65 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.mock_input_rate` | `weightroom.mock_input_rate`: Input token estimate | loadcoach/setting_catalog.py (general) | test_setting_display, test_settings_history, test_settings_workspace +1 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.mock_output_rate` | `weightroom.mock_output_rate`: Output token estimate | loadcoach/setting_catalog.py (general) | test_setting_display, test_settings_history, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_after_minutes` | `weightroom.notify_after_minutes`: Unacknowledged delay | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_min_state` | `weightroom.notify_min_state`: Notify when | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_ntfy_token` | `weightroom.notify_ntfy_token`: ntfy bearer token | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_ntfy_topic` | `weightroom.notify_ntfy_topic`: ntfy topic | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_ntfy_url` | `weightroom.notify_ntfy_url`: ntfy server URL | loadcoach/setting_catalog.py (alerts) | test_setting_catalog, test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_quiet_hours` | `weightroom.notify_quiet_hours`: Quiet hours | loadcoach/setting_catalog.py (alerts) | test_setting_catalog, test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_repeat_minutes` | `weightroom.notify_repeat_minutes`: Repeat open episodes | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_site_url` | `weightroom.notify_site_url`: Notification site URL | loadcoach/setting_catalog.py (alerts) | test_setting_catalog, test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_smtp_from` | `weightroom.notify_smtp_from`: Email sender | loadcoach/setting_catalog.py (alerts) | test_setting_catalog, test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_smtp_host` | `weightroom.notify_smtp_host`: SMTP host | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_smtp_password` | `weightroom.notify_smtp_password`: SMTP password | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_smtp_port` | `weightroom.notify_smtp_port`: SMTP port | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_smtp_security` | `weightroom.notify_smtp_security`: SMTP security | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_smtp_to` | `weightroom.notify_smtp_to`: Operational email recipients | loadcoach/setting_catalog.py (alerts) | test_setting_catalog, test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_smtp_username` | `weightroom.notify_smtp_username`: SMTP username | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_webhook_secret` | `weightroom.notify_webhook_secret`: Webhook signing secret | loadcoach/setting_catalog.py (alerts) | test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.notify_webhook_url` | `weightroom.notify_webhook_url`: Webhook URL | loadcoach/setting_catalog.py (alerts) | test_setting_catalog, test_setting_notifications | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.observation_alert_hold_seconds` | `weightroom.observation_alert_hold_seconds`: Alert hold time | loadcoach/setting_catalog.py (alerts) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.observation_error_percent` | `weightroom.observation_error_percent`: Request error threshold | loadcoach/setting_catalog.py (alerts) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.observation_keep_days` | `weightroom.observation_keep_days`: Span retention | loadcoach/setting_catalog.py (retention) | test_setting_observation, test_settings_workspace | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.observation_max_spans` | `weightroom.observation_max_spans`: Span count cap | loadcoach/setting_catalog.py (retention) | test_setting_observation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.observation_min_samples` | `weightroom.observation_min_samples`: Minimum request samples | loadcoach/setting_catalog.py (alerts) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.observation_p95_seconds` | `weightroom.observation_p95_seconds`: Request latency threshold | loadcoach/setting_catalog.py (alerts) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.observation_quiet_routes` | `weightroom.observation_quiet_routes`: Quiet routes | loadcoach/setting_catalog.py (retention) | test_observability, test_setting_catalog, test_setting_observation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.observation_success_percent` | `weightroom.observation_success_percent`: Successful traces kept | loadcoach/setting_catalog.py (retention) | test_setting_observation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.observation_window_seconds` | `weightroom.observation_window_seconds`: Observation window | loadcoach/setting_catalog.py (alerts) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.origins` | `weightroom.origins`: Origins | loadcoach/setting_catalog.py (machine) | test_image_compare, test_sampler_comparison, test_setting_security +2 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.plugins_dir` | `weightroom.plugins_dir`: Plugins dir | loadcoach/setting_catalog.py (machine) | test_database_migration, test_plugin_turnstile, test_postgresql +1 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.port` | `weightroom.port`: Port | loadcoach/setting_catalog.py (machine) | benchmark_clients, chat_clients, front_helpers +49 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.responses_max_mib` | `weightroom.responses_max_mib`: Stored Responses per account size | loadcoach/setting_catalog.py (limits) | test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.responses_max_records` | `weightroom.responses_max_records`: Stored Responses per account | loadcoach/setting_catalog.py (limits) | test_response_storage, test_setting_limits | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.secure` | `weightroom.secure`: Secure | loadcoach/setting_catalog.py (machine) | test_setting_security, test_settings_machine, test_setup_recovery +4 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.site_banner` | `weightroom.site_banner`: Site announcement | loadcoach/setting_catalog.py (general) | test_setting_catalog, test_setting_site, test_settings_history +1 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.site_name` | `weightroom.site_name`: Site name | loadcoach/setting_catalog.py (general) | test_data_fingerprint, test_setting_site, test_settings_workspace +1 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.spotter` | `weightroom.spotter`: Spotter | loadcoach/setting_catalog.py (machine) | front_helpers, test_alembic_history, test_alerts +46 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.third_party_services` | `weightroom.third_party_services`: Third-party services to track | loadcoach/setting_catalog.py (alerts) | test_setting_catalog, test_settings_workspace, test_weightroom | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.timezone` | `weightroom.timezone`: Time zone | loadcoach/setting_catalog.py (general) | fingerprint_samples, test_account_designs, test_account_settings +22 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.toollocker` | `weightroom.toollocker`: Toollocker | loadcoach/setting_catalog.py (machine) | fake_tool_server, test_api_guide, test_app +36 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.toollocker_runs_on_front` | `weightroom.toollocker_runs_on_front`: ToolLocker runs on control node | loadcoach/setting_catalog.py (machine) | test_front_toollocker, test_node_choice | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.trusted_proxies` | `weightroom.trusted_proxies`: Trusted proxies | loadcoach/setting_catalog.py (security) | test_setting_security, test_setup_recovery | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.turnstile` | `weightroom.turnstile`: Turnstile | loadcoach/setting_catalog.py (machine) | benchmark_clients, front_helpers, plugin_helpers +146 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.video_max_height` | `weightroom.video_max_height`: Maximum landscape height | loadcoach/setting_catalog.py (video) | test_video_requests | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.video_max_seconds` | `weightroom.video_max_seconds`: Maximum clip length | loadcoach/setting_catalog.py (video) | test_video_requests | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.video_max_width` | `weightroom.video_max_width`: Maximum landscape width | loadcoach/setting_catalog.py (video) | test_video_requests | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.video_output_max_mib` | `weightroom.video_output_max_mib`: Maximum output file | loadcoach/setting_catalog.py (video) | test_video_store | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.video_quota_gib` | `weightroom.video_quota_gib`: Optional video quota per account | loadcoach/setting_catalog.py (video) | test_video_store | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.video_retention_days` | `weightroom.video_retention_days`: Clip retention | loadcoach/setting_catalog.py (video) | test_video_api, test_video_pages | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.video_soundtrack_remux` | `weightroom.video_soundtrack_remux`: Opus soundtracks | loadcoach/setting_catalog.py (video) | test_parity_characterisation | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.voice_gateway` | `weightroom.voice_gateway`: Voice gateway | loadcoach/setting_catalog.py (machine) | test_voice_admin | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.wake_address` | `weightroom.wake_address`: Wake address | loadcoach/setting_catalog.py (machine) | test_machines, test_pairing, test_schedule_wake +8 | settings store; secrets as `*_FILE` (6) |  |  |  |
| `setting weightroom.wake_mac` | `weightroom.wake_mac`: Wake mac | loadcoach/setting_catalog.py (machine) | test_front_toollocker, test_host_settings, test_machines +15 | settings store; secrets as `*_FILE` (6) |  |  |  |

## Abilities

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `ability benchmark` | `benchmark` | loadcoach/groups.py | benchmark_clients, conftest, fake_llama_server +36 | suite-auth abilities (10) |  |  |  |
| `ability break-lock` | `break-lock` | loadcoach/groups.py | test_app | suite-auth abilities (10) |  |  |  |
| `ability clear-line` | `clear-line` | loadcoach/groups.py | test_two_machines | suite-auth abilities (10) |  |  |  |
| `ability drain` | `drain` | loadcoach/groups.py | test_app, test_batches, test_hold +7 | suite-auth abilities (10) |  |  |  |
| `ability follow-settings` | `follow-settings` | loadcoach/groups.py | test_app, test_components, test_front_tasks +8 | suite-auth abilities (10) |  |  |  |
| `ability front-manage-plugins` | `front-manage-plugins` | loadcoach/groups.py | test_console_pages | suite-auth abilities (10) |  |  |  |
| `ability front-phone` | `front-phone` | weightroom/app.py FRONT_ABILITIES | test_sso, test_voice_phone_postgresql, test_voice_phone_registration | suite-auth abilities (10) |  |  |  |
| `ability front-plugins` | `front-plugins` | loadcoach/groups.py | test_plugin_activity, test_plugin_front, test_plugin_turnstile +1 | suite-auth abilities (10) |  |  |  |
| `ability front-voice` | `front-voice` | weightroom/app.py FRONT_ABILITIES | test_benchmark_pages, test_chat_controls, test_parity_jobs +20 | suite-auth abilities (10) |  |  |  |
| `ability front-wake` | `front-wake` | weightroom/app.py FRONT_ABILITIES | test_app, test_machine_telemetry, test_node_availability_browser +6 | suite-auth abilities (10) |  |  |  |
| `ability high` | `high` | loadcoach/groups.py | test_app, test_benchmark_pages, test_benchmarks +18 | suite-auth abilities (10) |  |  |  |
| `ability hold` | `hold` | loadcoach/groups.py | test_app, test_cards, test_component_versions +25 | suite-auth abilities (10) |  |  |  |
| `ability hosted` | `hosted` | loadcoach/groups.py | test_app, test_app_view, test_classifiers +18 | suite-auth abilities (10) |  |  |  |
| `ability load` | `load` | loadcoach/groups.py | conftest, fake_llama_server, test_alerts +84 | suite-auth abilities (10) |  |  |  |
| `ability lock` | `lock` | loadcoach/groups.py | plugin_helpers, test_app, test_backups +35 | suite-auth abilities (10) |  |  |  |
| `ability manage-groups` | `manage-groups` | loadcoach/groups.py | test_app, test_console_pages, test_setting_spending +2 | suite-auth abilities (10) |  |  |  |
| `ability manage-hosted` | `manage-hosted` | loadcoach/groups.py | test_hosted_front, test_navigation, test_setting_spending | suite-auth abilities (10) |  |  |  |
| `ability manage-models` | `manage-models` | loadcoach/groups.py | test_app_view, test_audio_install_targets, test_benchmark_pages +21 | suite-auth abilities (10) |  |  |  |
| `ability manage-settings` | `manage-settings` | loadcoach/groups.py | test_benchmark_pages, test_component_versions, test_components +23 | suite-auth abilities (10) |  |  |  |
| `ability manage-users` | `manage-users` | loadcoach/groups.py | test_app, test_console_pages, test_response_storage +3 | suite-auth abilities (10) |  |  |  |
| `ability manage-workflows` | `manage-workflows` | loadcoach/groups.py | test_image_workflow_graphs, test_image_workflow_page | suite-auth abilities (10) |  |  |  |
| `ability mirror-users` | `mirror-users` | loadcoach/groups.py | test_app, test_setting_notifications, test_turnstile +1 | suite-auth abilities (10) |  |  |  |
| `ability phone-sessions` | `phone-sessions` | loadcoach/groups.py | test_app, test_setup_recovery, test_sso +3 | suite-auth abilities (10) |  |  |  |
| `ability power` | `power` | loadcoach/groups.py | test_alerts, test_app, test_compute_nodes_browser +7 | suite-auth abilities (10) |  |  |  |
| `ability rate-answers` | `rate-answers` | loadcoach/groups.py | test_reliability, test_reliability_pages | suite-auth abilities (10) |  |  |  |
| `ability restart-services` | `restart-services` | loadcoach/groups.py | test_console_pages, test_spotter, test_telemetry_workspace +2 | suite-auth abilities (10) |  |  |  |
| `ability see-all` | `see-all` | loadcoach/groups.py | test_app, test_console_pages, test_setup_recovery +1 | suite-auth abilities (10) |  |  |  |
| `ability see-capture` | `see-capture` | loadcoach/groups.py | test_app, test_request_ledger | suite-auth abilities (10) |  |  |  |
| `ability see-log` | `see-log` | loadcoach/groups.py | test_alert_guidance, test_app, test_app_view +8 | suite-auth abilities (10) |  |  |  |
| `ability see-summaries` | `see-summaries` | loadcoach/groups.py | test_usage | suite-auth abilities (10) |  |  |  |
| `ability sign-in` | `sign-in` | loadcoach/groups.py | test_api_guide, test_app, test_app_view +24 | suite-auth abilities (10) |  |  |  |
| `ability sign-in-page` | `sign-in-page` | loadcoach/groups.py | test_app, test_sso, test_sso_issuer | suite-auth abilities (10) |  |  |  |
| `ability stop` | `stop` | loadcoach/groups.py | fake_llama_server, test_app, test_benchmark_server_cleanup +63 | suite-auth abilities (10) |  |  |  |
| `ability superuser` | `superuser` | loadcoach/groups.py | test_account_settings, test_app, test_benchmark_pages +18 | suite-auth abilities (10) |  |  |  |
| `ability unload` | `unload` | loadcoach/groups.py | test_app, test_cards, test_context +10 | suite-auth abilities (10) |  |  |  |
| `ability unlogged` | `unlogged` | loadcoach/groups.py | test_app, test_chat_controls, test_console_browser +12 | suite-auth abilities (10) |  |  |  |
| `ability use-tools` | `use-tools` | loadcoach/groups.py | test_app, test_app_view, test_docs_help +7 | suite-auth abilities (10) |  |  |  |
| `ability web-research` | `web-research` | loadcoach/groups.py | test_toollocker | suite-auth abilities (10) |  |  |  |

## Commands

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `command loadcoach list` | `loadcoach list` | loadcoach/cli.py:680 | api_shapes, conftest, fake_hub +132 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach add` | `loadcoach add` | loadcoach/cli.py:686 | conftest, model_form, test_abstention +139 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach locks` | `loadcoach locks` | loadcoach/cli.py:692 | test_model_install, test_setting_security, test_weightroom | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach unlock` | `loadcoach unlock` | loadcoach/cli.py:704 | test_app, test_cards, test_database_migration +3 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach group` | `loadcoach group` | loadcoach/cli.py:717 | front_helpers, test_alerts, test_allowances +84 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach enable` | `loadcoach enable` | loadcoach/cli.py:723 | fake_llama_server, plugin_helpers, test_app +11 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach disable` | `loadcoach disable` | loadcoach/cli.py:729 | test_app, test_installer_distros, test_review_regressions +2 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach remove` | `loadcoach remove` | loadcoach/cli.py:735 | test_account_settings, test_allowances, test_api_guide +48 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach key` | `loadcoach key` | loadcoach/cli.py:741 | api_shapes, chat_clients, conftest +183 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach unkey` | `loadcoach unkey` | loadcoach/cli.py:747 | test_app | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach password` | `loadcoach password` | loadcoach/cli.py:753 | test_account_designs, test_account_settings, test_app +37 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach temporary` | `loadcoach temporary` | loadcoach/cli.py:763 | test_app, test_chat_controls, test_database_console +16 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach forget-code` | `loadcoach forget-code` | loadcoach/cli.py:769 | test_app | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach seeds` | `loadcoach seeds` | loadcoach/cli.py:775 | test_suite_crypto | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach show` | `loadcoach show` | loadcoach/cli.py:797 | fake_nvidia_smi, front_helpers, test_app +19 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach adjust` | `loadcoach adjust` | loadcoach/cli.py:803 | test_app | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach list` | `loadcoach list` | loadcoach/cli.py:842 | api_shapes, conftest, fake_hub +132 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach show` | `loadcoach show` | loadcoach/cli.py:848 | fake_nvidia_smi, front_helpers, test_app +19 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach export` | `loadcoach export` | loadcoach/cli.py:854 | test_app, test_app_view, test_batch_history +22 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach add` | `loadcoach add` | loadcoach/cli.py:860 | conftest, model_form, test_abstention +139 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach set` | `loadcoach set` | loadcoach/cli.py:866 | api_shapes, conftest, fake_hub +164 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach remove` | `loadcoach remove` | loadcoach/cli.py:872 | test_account_settings, test_allowances, test_api_guide +48 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach import` | `loadcoach import` | loadcoach/cli.py:878 | api_shapes, benchmark_clients, chat_clients +352 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach list` | `loadcoach list` | loadcoach/cli.py:900 | api_shapes, conftest, fake_hub +132 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach show` | `loadcoach show` | loadcoach/cli.py:906 | fake_nvidia_smi, front_helpers, test_app +19 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach export` | `loadcoach export` | loadcoach/cli.py:912 | test_app, test_app_view, test_batch_history +22 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach add` | `loadcoach add` | loadcoach/cli.py:918 | conftest, model_form, test_abstention +139 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach set` | `loadcoach set` | loadcoach/cli.py:924 | api_shapes, conftest, fake_hub +164 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach order` | `loadcoach order` | loadcoach/cli.py:930 | model_form, test_app, test_audio_models_browser +33 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach rename` | `loadcoach rename` | loadcoach/cli.py:936 | test_allowances, test_app, test_chat_controls +27 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach forget-measure` | `loadcoach forget-measure` | loadcoach/cli.py:942 | test_app, test_weightroom | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach remove` | `loadcoach remove` | loadcoach/cli.py:948 | test_account_settings, test_allowances, test_api_guide +48 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach verify` | `loadcoach verify` | loadcoach/cli.py:973 | test_allowances, test_app, test_backups +30 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach settings` | `loadcoach settings` | loadcoach/cli.py:1000 | fingerprint_samples, front_helpers, plugin_helpers +226 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach list` | `loadcoach list` | loadcoach/cli.py:1028 | api_shapes, conftest, fake_hub +132 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach save` | `loadcoach save` | loadcoach/cli.py:1034 | front_helpers, test_account_settings, test_allowances +65 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach preview` | `loadcoach preview` | loadcoach/cli.py:1047 | test_account_designs, test_audio_install_targets, test_backups +29 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach apply` | `loadcoach apply` | loadcoach/cli.py:1053 | test_app, test_database_console, test_database_consolidation +19 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach request` | `loadcoach request` | loadcoach/cli.py:1059 | api_shapes, chat_clients, fake_hub +213 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach renew` | `loadcoach renew` | loadcoach/cli.py:1065 | test_loadouts, test_media_loadouts, test_node_tls +2 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach release` | `loadcoach release` | loadcoach/cli.py:1071 | test_app, test_asgi_stream, test_benchmark_server_cleanup +37 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach delete` | `loadcoach delete` | loadcoach/cli.py:1077 | test_app, test_batches, test_cards +47 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach status` | `loadcoach status` | loadcoach/cli.py:1083 | api_shapes, fake_llama_server, front_helpers +171 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach drain` | `loadcoach drain` | loadcoach/cli.py:1089 | test_app, test_batches, test_hold +7 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach unlock` | `loadcoach unlock` | loadcoach/cli.py:1095 | test_app, test_cards, test_database_migration +3 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach clear` | `loadcoach clear` | loadcoach/cli.py:1101 | test_abstention, test_app, test_audio_models_browser +60 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach stop` | `loadcoach stop` | loadcoach/cli.py:1107 | fake_llama_server, test_app, test_benchmark_server_cleanup +63 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach peek` | `loadcoach peek` | loadcoach/cli.py:1113 | test_app, test_chat_controls, test_default_node_inventory +6 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach search` | `loadcoach search` | loadcoach/cli.py:1119 | conftest, fake_hub, fake_llama_server +57 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach download` | `loadcoach download` | loadcoach/cli.py:1125 | test_app, test_classifier_browser, test_collection_pages +17 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach downloads` | `loadcoach downloads` | loadcoach/cli.py:1137 | fake_hub, test_app, test_classifier_browser +13 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command loadcoach fingerprints` | `loadcoach fingerprints` | loadcoach/cli.py:1149 | test_app, test_data_fingerprint, test_fingerprints +9 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command spotter serve` | `spotter serve` | spotter/app.py:864 | conftest, fake_tool_server, test_allowances +15 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command toollocker serve` | `toollocker serve` | toollocker/door.py:595 | conftest, fake_tool_server, test_allowances +15 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command turnstile serve` | `turnstile serve` | turnstile/app.py:4196 | conftest, fake_tool_server, test_allowances +15 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command voice-gateway serve` | `voice-gateway serve` | voice/gateway.py:1293 | conftest, fake_tool_server, test_allowances +15 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command voice serve` | `voice serve` | voice/service.py:840 | conftest, fake_tool_server, test_allowances +15 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command weightroom pair` | `weightroom pair` | weightroom/app.py:7609 | test_benchmark_results, test_database_consolidation, test_model_image_settings +6 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command weightroom accounts-from` | `weightroom accounts-from` | weightroom/app.py:7631 | test_allowances, test_app | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command weightroom roles-from` | `weightroom roles-from` | weightroom/app.py:7655 | test_app, test_roles | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command weightroom outside-from` | `weightroom outside-from` | weightroom/app.py:7680 | test_hosted_front | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command weightroom batches-from` | `weightroom batches-from` | weightroom/app.py:7698 | test_hosted_front | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command weightroom log-from` | `weightroom log-from` | weightroom/app.py:7731 | test_log_front | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg status` | `owg status` | scripts/owg | fake_llama_server, front_helpers, test_app +81 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg start` | `owg start` | scripts/owg | test_alert_desk, test_app, test_arithmetic_hardening +22 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg stop` | `owg stop` | scripts/owg | fake_llama_server, test_app, test_benchmark_server_cleanup +27 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg restart` | `owg restart` | scripts/owg | test_app, test_compose_mode, test_engine_upgrades +13 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg logs` | `owg logs` | scripts/owg | test_account_designs, test_compose_mode, test_image_install_docker +1 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg update` | `owg update` | scripts/owg | test_engine_build_tools, test_installer_update, test_llamacpp_setup +5 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg rollback` | `owg rollback` | scripts/owg | test_compose_mode | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg upgrade` | `owg upgrade` | scripts/owg | test_compose_mode, test_engine_upgrades | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg repair` | `owg repair` | scripts/owg | test_installer, test_setup_recovery | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg install` | `owg install` | scripts/owg | test_audio_models_browser, test_discard_install, test_documentation +8 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg discard-install` | `owg discard-install` | scripts/owg | test_discard_install | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg doctor` | `owg doctor` | scripts/owg | test_installer_distros | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg pair` | `owg pair` | scripts/owg | test_paired_json, test_pairing | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg nas` | `owg nas` | scripts/owg | test_app, test_file_library, test_nas_mount +3 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg data-fingerprint` | `owg data-fingerprint` | scripts/owg | test_data_fingerprint | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg settings` | `owg settings` | scripts/owg | front_helpers, plugin_helpers, test_alerts +116 | unchanged (owg CLI; 9 changes what it runs) |  |  |  |
| `command owg uninstall` | `owg uninstall` | scripts/owg | test_installer, test_setup_recovery | unchanged (owg CLI; 9 changes what it runs) |  |  |  |

## Background jobs

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `job weightroom watch` | weightroom: `watch`, polls compute for the Status page | weightroom/app.py | test_benchmark_pages, test_benchmark_server_cleanup, test_component_versions +3 | same program (7) |  |  |  |
| `job weightroom watch_alerts` | weightroom: `watch_alerts`, collects operational alerts and sends notifications | weightroom/app.py | test_setting_notifications | same program (7) |  |  |  |
| `job weightroom sweep` | weightroom: `sweep`, conversation retention and temporary-chat expiry | weightroom/conversations.py | test_generation_canvas, test_image_compare, test_mirrorwall +5 | same program (7) |  |  |  |
| `job weightroom ScheduleWorker` | weightroom: `ScheduleWorker`, runs saved schedules and the built-in control node backup | weightroom/schedules.py | test_model_image_settings, test_schedule_wake, test_schedules +1 | same program (7) |  |  |  |
| `job weightroom worker` | weightroom: `worker`, database console jobs | weightroom/database_console.py | api_shapes, test_alert_guidance, test_arithmetic_hardening +50 | same program (7) |  |  |  |
| `job turnstile tidy` | turnstile: `tidy`, daily: sessions, SSO, event-log and observation pruning, reliability | turnstile/app.py | test_app, test_event_log_prune, test_setting_retention +1 | same program (7) |  |  |  |
| `job turnstile rotate_due_keys` | turnstile: `rotate_due_keys`, scheduled machine-key rotation | turnstile/app.py | test_machine_key | same program (7) |  |  |  |
| `job turnstile checkpoint_installations` | turnstile: `checkpoint_installations`, model installation progress | turnstile/app.py | test_parity_jobs | same program (7) |  |  |  |
| `job turnstile Machines.run` | turnstile: `Machines.run`, polls every node | turnstile/machines.py | chat_clients, conftest, front_helpers +172 | same program (7) |  |  |  |
| `job turnstile renew` | turnstile: `renew`, realtime session renewal | turnstile/realtime.py | test_loadouts, test_media_loadouts, test_node_tls +2 | same program (7) |  |  |  |
| `job turnstile snapshots` | turnstile: `snapshots`, media job progress | turnstile/media_jobs.py | test_backups, test_console_pages, test_sdcpp +1 | same program (7) |  |  |  |
| `job turnstile mirror` | turnstile: `mirror`, plugin catalogue mirror | plugins/_turnstile.py | test_app, test_plugin_front, test_setting_notifications +2 | same program (7) |  |  |  |
| `job turnstile Controller.run` | turnstile: `Controller.run`, plugin workers | plugins/_controller.py | chat_clients, conftest, front_helpers +172 | same program (7) |  |  |  |
| `job loadcoach forget_old_entries` | loadcoach: `forget_old_entries`, log and batch retention | loadcoach/app.py | test_app, test_event_log_prune, test_observability +3 | same program (7) |  |  |  |
| `job loadcoach send_log` | loadcoach: `send_log`, forwards event entries to the control node | loadcoach/front.py | test_log_front | same program (7) |  |  |  |
| `job loadcoach keep_valid` | loadcoach: `keep_valid`, node certificate renewal | loadcoach/node_certificate.py | test_node_tls | same program (7) |  |  |  |
| `job loadcoach keep_fresh` | loadcoach: `keep_fresh`, TLS listener certificate reload | loadcoach/tls.py | test_parity_jobs | same program (7) |  |  |  |
| `job loadcoach Qualification.run` | loadcoach: `Qualification.run`, idle image-model qualification | loadcoach/qualification.py | chat_clients, conftest, front_helpers +172 | same program (7) |  |  |  |
| `job loadcoach component_versions.watch` | loadcoach: `component_versions.watch`, installed component versions | loadcoach/component_versions.py | test_benchmark_pages, test_benchmark_server_cleanup, test_component_versions +3 | same program (7) |  |  |  |
| `job loadcoach settings.follow` | loadcoach: `settings.follow`, follows settings changes from the control node | loadcoach/settings.py | test_app, test_audio_translations_browser, test_front_chat +9 | same program (7) |  |  |  |
| `job loadcoach ObservationStore.run` | loadcoach: `ObservationStore.run`, observation span writer | loadcoach/observation_store.py | chat_clients, conftest, front_helpers +172 | same program (7) |  |  |  |
| `job loadcoach Packages.follow` | loadcoach: `Packages.follow`, audio package installs | soundroom/packages.py | test_app, test_audio_translations_browser, test_front_chat +9 | same program (7) |  |  |  |
| `job spotter keep_watch` | spotter: `keep_watch`, telemetry readings | spotter/app.py | test_spotter | same program (7) |  |  |  |
| `job spotter keep_files` | spotter: `keep_files`, model-file index | spotter/app.py | test_file_index, test_image_library_check, test_mirrorwall_components | same program (7) |  |  |  |
| `job voice maintain` | voice: `maintain`, voice sessions | voice/service.py | test_parity_jobs | same program (7) |  |  |  |
| `job voice-gateway reap` | voice-gateway: `reap`, ends idle calls | voice/gateway.py | test_voice_gateway | same program (7) |  |  |  |
| `job voice-gateway refresh_prompts` | voice-gateway: `refresh_prompts`, saved voice prompts | voice/gateway.py | test_voice_admin, test_voice_prompt_recordings | same program (7) |  |  |  |

## Installer paths

| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |
|---|---|---|---|---|---|---|---|
| `installer install.sh --dir` | install.sh --dir: used by both (owg passes it) | install.sh | test_discard_install, test_engine_upgrades, test_install_components +7 | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --system` | install.sh --system: used by neither | install.sh | test_engine_build_tools, test_installer_distros | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --topology` | install.sh --topology: used by both (prompt: front, compute) | install.sh | test_engine_build_tools, test_install_components, test_installer +4 | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --yes` | install.sh --yes: used by both (owg --yes) | install.sh | test_compose_mode, test_discard_install, test_engine_build_tools +9 | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --express` | install.sh --express: used by both (alias of --yes) | install.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --admin` | install.sh --admin: used by k-srv (prompt) | install.sh | test_installer, test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --front-url` | install.sh --front-url: used by jpk-main (from --join) | install.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --machine-key-file` | install.sh --machine-key-file: used by neither | install.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --compute-url` | install.sh --compute-url: used by neither | install.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --join` | install.sh --join: used by jpk-main | install.sh | test_compute_nodes_browser, test_pairing, test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --code` | install.sh --code: used by jpk-main | install.sh | test_compute_nodes_browser, test_pairing, test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --llama` | install.sh --llama: used by both (auto) | install.sh | test_install_components, test_installer, test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --database` | install.sh --database: used by both (sqlite) | install.sh | test_install_components, test_installer, test_installer_distros | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --voice` | install.sh --voice: used by neither | install.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --platform-services` | install.sh --platform-services: used by both (default) | install.sh | test_platform_services | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --voice-key-file` | install.sh --voice-key-file: used by neither | install.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --power-control` | install.sh --power-control: used by neither | install.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --wake-mac` | install.sh --wake-mac: used by jpk-main (prompt) | install.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --wake-address` | install.sh --wake-address: used by jpk-main (prompt) | install.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --nas` | install.sh --nas: used by neither | install.sh | test_nas_mount | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --nas-user` | install.sh --nas-user: used by neither | install.sh | test_nas_mount | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --nas-at` | install.sh --nas-at: used by neither | install.sh | test_nas_mount | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --nas-storage` | install.sh --nas-storage: used by neither | install.sh | test_nas_mount | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --behind-proxy` | install.sh --behind-proxy: used by k-srv (prompt) | install.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --no-model` | install.sh --no-model: used by neither | install.sh | test_installer, test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --no-linger` | install.sh --no-linger: used by neither | install.sh | test_installer | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --no-browser` | install.sh --no-browser: used by neither | install.sh | test_installer, test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --ref` | install.sh --ref: used by neither | install.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --plain` | install.sh --plain: used by both | install.sh | test_compose_mode, test_nas_mount, test_settings_restart | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --update` | install.sh --update: used by both (owg update) | install.sh | test_installer_update | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --repair` | install.sh --repair: used by neither | install.sh | test_installer, test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --components` | install.sh --components: used by jpk-main (owg install) | install.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --discard-install` | install.sh --discard-install: used by neither | install.sh | test_discard_install | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --services` | install.sh --services: used by neither | install.sh | test_install_components, test_installer, test_installer_distros +3 | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --strata` | install.sh --strata: used by both (keep) | install.sh | test_engine_build_tools, test_install_components, test_installer_update | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --strata-host-ram-mib` | install.sh --strata-host-ram-mib: used by both (default) | install.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --sdcpp` | install.sh --sdcpp: used by jpk-main (install) | install.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --sdcpp-backend` | install.sh --sdcpp-backend: used by jpk-main (cuda) | install.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --audiocpp` | install.sh --audiocpp: used by jpk-main (install) | install.sh | test_engine_build_tools, test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --whispercpp` | install.sh --whispercpp: used by jpk-main (install) | install.sh | test_whispercpp | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --audiocpp-backend` | install.sh --audiocpp-backend: used by jpk-main (cuda) | install.sh | test_engine_build_tools, test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --whispercpp-backend` | install.sh --whispercpp-backend: used by jpk-main (cuda) | install.sh | test_whispercpp | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --classifier-tools` | install.sh --classifier-tools: used by jpk-main (install) | install.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --uninstall` | install.sh --uninstall: used by both (owg uninstall, before reinstalls) | install.sh | test_installer, test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --everything` | install.sh --everything: used by neither | install.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --no-backup` | install.sh --no-backup: used by neither | install.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh -h` | install.sh -h: used by both | install.sh | fake_llama_server, test_app, test_installer +1 | kept (owner, 2026-12-21) |  |  |  |
| `installer install.sh --help` | install.sh --help: used by both | install.sh | fake_llama_server, test_app, test_identity_bundle +4 | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --check` | install-suite.sh --check: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_alembic_history, test_engine_upgrades, test_env_example +3 | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --dry-run` | install-suite.sh --dry-run: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_install_components, test_installer, test_sdcpp +2 | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --services` | install-suite.sh --services: used by both, through install.sh | scripts/install-suite.sh | test_install_components, test_installer, test_installer_distros +3 | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --preset` | install-suite.sh --preset: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_installer | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --database` | install-suite.sh --database: used by both, through install.sh | scripts/install-suite.sh | test_install_components, test_installer, test_installer_distros | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --dsn` | install-suite.sh --dsn: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_installer | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --install-postgresql` | install-suite.sh --install-postgresql: used by neither (install.sh passes it only for PostgreSQL) | scripts/install-suite.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --provision-postgresql` | install-suite.sh --provision-postgresql: used by neither (install.sh passes it only for PostgreSQL) | scripts/install-suite.sh | test_installer | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --pgvector` | install-suite.sh --pgvector: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --strata` | install-suite.sh --strata: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_engine_build_tools, test_install_components, test_installer_update | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --strata-host-ram-mib` | install-suite.sh --strata-host-ram-mib: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --sdcpp` | install-suite.sh --sdcpp: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --sdcpp-backend` | install-suite.sh --sdcpp-backend: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --audiocpp` | install-suite.sh --audiocpp: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_engine_build_tools, test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --whispercpp` | install-suite.sh --whispercpp: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_whispercpp | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --audiocpp-backend` | install-suite.sh --audiocpp-backend: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_engine_build_tools, test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --whispercpp-backend` | install-suite.sh --whispercpp-backend: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_whispercpp | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --classifier-tools` | install-suite.sh --classifier-tools: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --no-start` | install-suite.sh --no-start: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | test_tool_host_installer | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --topology` | install-suite.sh --topology: used by both, through install.sh | scripts/install-suite.sh | test_engine_build_tools, test_install_components, test_installer +4 | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --address` | install-suite.sh --address: used by both, through install.sh | scripts/install-suite.sh | test_setting_security, test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --front-url` | install-suite.sh --front-url: used by both, through install.sh | scripts/install-suite.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --compute-url` | install-suite.sh --compute-url: used by neither (install.sh passes it only for a front with a fixed compute) | scripts/install-suite.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --llama-server` | install-suite.sh --llama-server: used by both, through install.sh | scripts/install-suite.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --machine-name` | install-suite.sh --machine-name: used by both, through install.sh | scripts/install-suite.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --wake-mac` | install-suite.sh --wake-mac: used by both, through install.sh | scripts/install-suite.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --wake-address` | install-suite.sh --wake-address: used by both, through install.sh | scripts/install-suite.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --behind-proxy` | install-suite.sh --behind-proxy: used by both, through install.sh | scripts/install-suite.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --voice-model` | install-suite.sh --voice-model: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --platform-services` | install-suite.sh --platform-services: used by both, through install.sh | scripts/install-suite.sh | test_platform_services | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --start-new` | install-suite.sh --start-new: used by both, through install.sh | scripts/install-suite.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --keep-existing-units` | install-suite.sh --keep-existing-units: used by both, through install.sh | scripts/install-suite.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --uv` | install-suite.sh --uv: used by both, through install.sh | scripts/install-suite.sh | test_locked_requirements | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --embedded` | install-suite.sh --embedded: used by both, through install.sh | scripts/install-suite.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --non-interactive` | install-suite.sh --non-interactive: used by both, through install.sh | scripts/install-suite.sh | test_install_components, test_installer | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --yes` | install-suite.sh --yes: used by both, through install.sh | scripts/install-suite.sh | test_compose_mode, test_discard_install, test_engine_build_tools +9 | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --root` | install-suite.sh --root: used by both, through install.sh | scripts/install-suite.sh | test_component_versions, test_compose_mode, test_data_fingerprint +9 | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh -h` | install-suite.sh -h: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | fake_llama_server, test_app, test_installer +1 | kept (owner, 2026-12-21) |  |  |  |
| `installer install-suite.sh --help` | install-suite.sh --help: used by neither (direct runs of install-suite.sh only) | scripts/install-suite.sh | fake_llama_server, test_app, test_identity_bundle +4 | kept (owner, 2026-12-21) |  |  |  |
| `installer uninstall.sh --dir` | uninstall.sh --dir: used by both (owg uninstall) | uninstall.sh | test_discard_install, test_engine_upgrades, test_install_components +7 | kept (owner, 2026-12-21) |  |  |  |
| `installer uninstall.sh --yes` | uninstall.sh --yes: used by both (owg uninstall --yes) | uninstall.sh | test_compose_mode, test_discard_install, test_engine_build_tools +9 | kept (owner, 2026-12-21) |  |  |  |
| `installer uninstall.sh --everything` | uninstall.sh --everything: used by neither | uninstall.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer uninstall.sh --purge` | uninstall.sh --purge: used by neither | uninstall.sh | **none** | kept (owner, 2026-12-21) |  |  |  |
| `installer uninstall.sh --no-backup` | uninstall.sh --no-backup: used by neither | uninstall.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer uninstall.sh --for-reinstall` | uninstall.sh --for-reinstall: used by both (install.sh over an old installation) | uninstall.sh | test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer uninstall.sh --plain` | uninstall.sh --plain: used by both | uninstall.sh | test_compose_mode, test_nas_mount, test_settings_restart | kept (owner, 2026-12-21) |  |  |  |
| `installer uninstall.sh -h` | uninstall.sh -h: used by both | uninstall.sh | fake_llama_server, test_app, test_installer +1 | kept (owner, 2026-12-21) |  |  |  |
| `installer uninstall.sh --help` | uninstall.sh --help: used by both | uninstall.sh | fake_llama_server, test_app, test_identity_bundle +4 | kept (owner, 2026-12-21) |  |  |  |
| `installer mode user` | mode user: used by both | install.sh | test_components, test_compose_mode, test_discard_install +5 | kept (owner, 2026-12-21) |  |  |  |
| `installer mode system (/opt/openweightgym, /etc/openweightgym, service account)` | mode system (/opt/openweightgym, /etc/openweightgym, service account): used by neither | install.sh, uninstall.sh, scripts/lib/receipt.sh | test_discard_install, test_engine_build_tools, test_installer_distros +1 | kept (owner, 2026-12-21) |  |  |  |
| `installer first install, interactive (curl piped to bash, prompts)` | first install, interactive (curl piped to bash, prompts): used by k-srv (7 times), jpk-main (once) | install.sh | test_console_pages, test_install_components, test_installer +2 | kept (owner, 2026-12-21) |  |  |  |
| `installer first install, pairing (curl piped to bash with --join URL --code CODE)` | first install, pairing (curl piped to bash with --join URL --code CODE): used by jpk-main (5 times) | install.sh | test_compute_nodes_browser, test_pairing, test_setup_recovery | kept (owner, 2026-12-21) |  |  |  |
| `installer topology all (front and compute on one machine)` | topology all (front and compute on one machine): used by neither | install.sh, scripts/install-suite.sh | test_alert_desk, test_bookmarkable_views, test_cpu_benchmarks +20 | kept (owner, 2026-12-21) |  |  |  |
| `installer topology front` | topology front: used by k-srv | install.sh | test_account_settings, test_alert_guidance, test_alerts +51 | kept (owner, 2026-12-21) |  |  |  |
| `installer topology compute` | topology compute: used by jpk-main | install.sh | test_account_settings, test_alert_guidance, test_audio_install_targets +70 | kept (owner, 2026-12-21) |  |  |  |
| `installer distro apt (Debian, Ubuntu)` | distro apt (Debian, Ubuntu): used by k-srv (Ubuntu 26.04) | scripts/lib/detect.sh | test_control_node_image, test_engine_build_tools, test_installer +3 | kept (owner, 2026-12-21) |  |  |  |
| `installer distro pacman (Arch)` | distro pacman (Arch): used by jpk-main (Omarchy) | scripts/lib/detect.sh | test_engine_build_tools, test_installer, test_installer_distros +1 | kept (owner, 2026-12-21) |  |  |  |
| `installer distro dnf / yum (Fedora, RHEL)` | distro dnf / yum (Fedora, RHEL): used by neither | scripts/lib/detect.sh, scripts/install-suite.sh | test_installer_distros | retired 2026-12-21 (phase 5 piece B) |  |  |  |
| `installer distro zypper (openSUSE)` | distro zypper (openSUSE): used by neither | scripts/lib/detect.sh, scripts/install-suite.sh | test_installer_distros | retired 2026-12-21 (phase 5 piece B) |  |  |  |
| `installer WSL2 notes and checks` | WSL2 notes and checks: used by neither | install.sh, scripts/lib/detect.sh | **none** | retired 2026-12-21 (phase 5 piece B) |  |  |  |
| `installer database sqlite` | database sqlite: used by both | scripts/install-suite.sh | test_installer_distros | kept (owner, 2026-12-21) |  |  |  |
| `installer database postgresql (install, provision, pgvector, DSNs)` | database postgresql (install, provision, pgvector, DSNs): used by neither | scripts/install-suite.sh, uninstall.sh | test_installer | kept (owner, 2026-12-21) |  |  |  |
| `installer NAS model storage (owg nas, --nas*)` | NAS model storage (owg nas, --nas*): used by neither | install.sh, scripts/lib/nas.sh, scripts/owg | test_nas_mount | kept (owner, 2026-12-21) |  |  |  |
| `installer voice services (--voice)` | voice services (--voice): used by neither | install.sh, scripts/install-suite.sh | test_install_components | kept (owner, 2026-12-21) |  |  |  |
| `installer power rule (--power-control)` | power rule (--power-control): used by neither | install.sh | test_installer_distros | kept (owner, 2026-12-21) |  |  |  |
| `installer linger (services run without a login)` | linger (services run without a login): used by jpk-main (enabled), k-srv (wanted, not enabled) | install.sh | test_installer, test_installer_distros | kept (owner, 2026-12-21) |  |  |  |
