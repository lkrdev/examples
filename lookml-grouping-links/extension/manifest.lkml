project_name: "lookml-grouping-links"

application: lookml-grouping-links {
  label: "LookML Grouping Links"
  # Pin to a commit SHA in production: .../examples/lookml-grouping-links/<short_sha>/bundle.js
  url: "https://cdn.lkr.dev/examples/lookml-grouping-links/latest/bundle.js"
  # For self-hosted upload:
  # file: "dist/bundle.js"
  # For local dev with `npm run dev`:
  # url: "https://localhost:8080/bundle.js"
  mount_points: {
    standalone: yes
  }
  entitlements: {
    local_storage: yes
    new_window: yes
    use_iframes: yes
    core_api_methods: [
      "all_projects",
      "all_project_files",
      "all_lookml_models",
      "lookml_model_explore"
    ]
    external_api_urls: ["https://cdn.lkr.dev"]
  }
}
