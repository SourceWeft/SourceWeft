// swift-tools-version:5.5

import PackageDescription

let package = Package(
  name: "tauri-plugin-store-purchases",
  platforms: [
    // StoreKit 2, which this plugin uses throughout, starts at iOS 15.
    .iOS(.v15)
  ],
  products: [
    .library(
      name: "tauri-plugin-store-purchases",
      type: .static,
      targets: ["tauri-plugin-store-purchases"])
  ],
  dependencies: [
    // Tauri copies its Swift API next to this package on every build.
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-store-purchases",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources")
  ]
)
