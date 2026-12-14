project_name: "report-column-extension"

application: report_builder {
  label: "Report Builder"
  file: "bundle.js"
  # url: "https://localhost:8080/bundle.js"
  mount_points: {
    standalone: yes
    dashboard_tile: no
    dashboard_vis: no
  }
  entitlements: {
    use_embeds: yes
    use_form_submit: yes
    core_api_methods: [
      "me",
      "folder_dashboards",
      "dashboard",
      "update_dashboard",
      "import_lookml_dashboard",
      "delete_dashboard",
      "create_look",
      "update_look",
      "delete_look",
      "create_query",
      "update_dashboard_element",
      "lookml_model_explore",
      "run_inline_query",
      "create_scheduled_plan",
      "scheduled_plan_run_once",
      "scheduled_plans_for_dashboard",
      "scheduled_plans_for_look",
      "delete_scheduled_plan"
    ]
  }
}
