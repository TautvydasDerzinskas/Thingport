# Thingport backend changelog

# [thingport-backend-v1.10.1](https://github.com/Thingport/Thingport/compare/thingport-backend-v1.10.0...thingport-backend-v1.10.1) (2026-12-21)


### Bug Fixes

* point repository links at the Thingport organization ([#578](https://github.com/Thingport/Thingport/issues/578)) ([dd94808](https://github.com/Thingport/Thingport/commit/dd94808cd97004c8b05b631cd2f7e4804c9f9d92))

# [thingport-backend-v1.10.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.9.1...thingport-backend-v1.10.0) (2026-12-20)


### Bug Fixes

* a failed script-only repair stays repairable, and an import answers its primary file ([9b2cc4a](https://github.com/TautvydasDerzinskas/Thingport/commit/9b2cc4a75e0af44131278fbde35232b1456ceb83))
* a model with no plates keeps what it stands on through renames, repairs and partners' copies ([2247d72](https://github.com/TautvydasDerzinskas/Thingport/commit/2247d72a8ab42059a76db35a0bb74567d284ad35))
* a script-only repair counts as done only once a file the model stands on is there ([217d141](https://github.com/TautvydasDerzinskas/Thingport/commit/217d141eefad61853b5c61120f27f8b18fb8fab5))
* admin storage settings save in order ([#534](https://github.com/TautvydasDerzinskas/Thingport/issues/534)) ([de9ac5b](https://github.com/TautvydasDerzinskas/Thingport/commit/de9ac5b2c7c9d5cbadda76bba4f9011e93d29a3c))
* big uploads plan again, zips are capped like tars, and CodeRabbit reviews every push again ([#567](https://github.com/TautvydasDerzinskas/Thingport/issues/567)) ([845ec0e](https://github.com/TautvydasDerzinskas/Thingport/commit/845ec0e8d6bc5f22a4a26c087610c93f3dfe67a3))
* models with no model files show and work everywhere ([3488fb0](https://github.com/TautvydasDerzinskas/Thingport/commit/3488fb0b1fdeb899c8250f9abe3bf3c8d5bc65d9))
* phase end 3: Grab's queued switch, MakerWorld's raw files once, Restore within the limit ([#562](https://github.com/TautvydasDerzinskas/Thingport/issues/562)) ([6f52421](https://github.com/TautvydasDerzinskas/Thingport/commit/6f52421ac0bca001108018ef3b99c6ed67366514))
* **storage:** adds and removals follow a rename that ran first; file actions match the server ([#535](https://github.com/TautvydasDerzinskas/Thingport/issues/535)) ([15260f6](https://github.com/TautvydasDerzinskas/Thingport/commit/15260f6da3d29e3ef128ff4fc38e3d5ba5c1bd53))
* **storage:** answer still settling when an undo fails, and steady two flaky tests ([#531](https://github.com/TautvydasDerzinskas/Thingport/issues/531)) ([a22085b](https://github.com/TautvydasDerzinskas/Thingport/commit/a22085b0e57f922ce5da9aadf46916c00260f243))
* **thingiverse:** download files again, and import NSFW things through Grab or your own sign-in ([#528](https://github.com/TautvydasDerzinskas/Thingport/issues/528)) ([15ccf8e](https://github.com/TautvydasDerzinskas/Thingport/commit/15ccf8e7659cedf520c7665ee9ce82f16a0df8a4)), closes [#470](https://github.com/TautvydasDerzinskas/Thingport/issues/470)


### Features

* an Include supporting files switch on imports, and MakerWorld's profile extras ([#557](https://github.com/TautvydasDerzinskas/Thingport/issues/557)) ([0b78de6](https://github.com/TautvydasDerzinskas/Thingport/commit/0b78de6794f8b62b462b96b8994c98d4c446c6e5))
* **explore:** search shared models and collections on Explore ([#573](https://github.com/TautvydasDerzinskas/Thingport/issues/573)) ([01d4273](https://github.com/TautvydasDerzinskas/Thingport/commit/01d42732be7b1ef9d0ae8dd6589eaeda333666dd))
* Free up space deletes supporting files by kind and format, with a dry run by person ([#565](https://github.com/TautvydasDerzinskas/Thingport/issues/565)) ([1376cb5](https://github.com/TautvydasDerzinskas/Thingport/commit/1376cb5900910fa3a4f97fa4af26ee2dee65598a))
* Grab's Include supporting files switch, sent with each import to an instance that takes it ([#558](https://github.com/TautvydasDerzinskas/Thingport/issues/558)) ([692cd1e](https://github.com/TautvydasDerzinskas/Thingport/commit/692cd1ecb5673c6e8e4d59d591e350701a785b40))
* imports keep a site's other files within a storage limit, starting with Thingiverse ([#538](https://github.com/TautvydasDerzinskas/Thingport/issues/538)) ([5ab0d05](https://github.com/TautvydasDerzinskas/Thingport/commit/5ab0d053a4a8fbc67e67dc973093040d92883649))
* imports list the site files they left out ([#539](https://github.com/TautvydasDerzinskas/Thingport/issues/539)) ([e4f242e](https://github.com/TautvydasDerzinskas/Thingport/commit/e4f242ee87e6b0293059a01682d8cb563454a2e9))
* keep designs that are only scripts, CAD or sliced files ([#527](https://github.com/TautvydasDerzinskas/Thingport/issues/527)) ([1435fef](https://github.com/TautvydasDerzinskas/Thingport/commit/1435feff52cd67c9e62303bfd7b3f3329c998615))
* MakerOnline's extras, signed by Grab within time limits, and restored through it ([#561](https://github.com/TautvydasDerzinskas/Thingport/issues/561)) ([6376b44](https://github.com/TautvydasDerzinskas/Thingport/commit/6376b44339f4b82461f8f23c51fb1840a23d1e51)), closes [#76](https://github.com/TautvydasDerzinskas/Thingport/issues/76)
* MakerWorld and the zip sites keep their zip's other files ([#542](https://github.com/TautvydasDerzinskas/Thingport/issues/542)) ([ecb9986](https://github.com/TautvydasDerzinskas/Thingport/commit/ecb99861d5570f2784a56dc27dd8d8d6b993f09c))
* **models:** filter models by whether they were printed instead of sorting by print count ([cbecaeb](https://github.com/TautvydasDerzinskas/Thingport/commit/cbecaeb472815ed3f9485f7a49b1606782946d95))
* print-profile sites keep what their profiles and zips bring ([#556](https://github.com/TautvydasDerzinskas/Thingport/issues/556)) ([a2b1bfc](https://github.com/TautvydasDerzinskas/Thingport/commit/a2b1bfc4a97acc63d135964f18dbb5ecab2fbada))
* **release-notes:** seasonal winter decor for What's new, the blog and release pictures ([cc1e5f7](https://github.com/TautvydasDerzinskas/Thingport/commit/cc1e5f79a2c413df24d96e7e24070ac7718a4924))
* restore or remove missing supporting files across the library ([#553](https://github.com/TautvydasDerzinskas/Thingport/issues/553)) ([0a7717a](https://github.com/TautvydasDerzinskas/Thingport/commit/0a7717a536afafb4e175b60906143c5ee5c56975))
* run Thingport in one container, with one version for the backend and frontend ([#559](https://github.com/TautvydasDerzinskas/Thingport/issues/559)) ([4ccdd4e](https://github.com/TautvydasDerzinskas/Thingport/commit/4ccdd4e00a80611c890f30cd34dad8cbdeef49b3)), closes [#560](https://github.com/TautvydasDerzinskas/Thingport/issues/560)
* set the upload size limit once, with UPLOAD_MAX_MB in .env ([#550](https://github.com/TautvydasDerzinskas/Thingport/issues/550)) ([f372ed1](https://github.com/TautvydasDerzinskas/Thingport/commit/f372ed1c414d27f6188a49b4869cdc65fc7fa006)), closes [#547](https://github.com/TautvydasDerzinskas/Thingport/issues/547)
* show missing supporting files, and restore them from their source or remove them ([#549](https://github.com/TautvydasDerzinskas/Thingport/issues/549)) ([2261a65](https://github.com/TautvydasDerzinskas/Thingport/commit/2261a6551285d196c07dec96208c0f3d6c16f1d9))
* show the slicer settings an uploaded 3MF holds, from Bambu, PrusaSlicer and Cura projects ([#554](https://github.com/TautvydasDerzinskas/Thingport/issues/554)) ([77f3f91](https://github.com/TautvydasDerzinskas/Thingport/commit/77f3f91aa04d5fdcdc4fcd36edee7e17f795bd71)), closes [#551](https://github.com/TautvydasDerzinskas/Thingport/issues/551)
* the listing and catalogue sites keep a model's other files ([#552](https://github.com/TautvydasDerzinskas/Thingport/issues/552)) ([7eebd9c](https://github.com/TautvydasDerzinskas/Thingport/commit/7eebd9cd7650f6448daa8ceac4220083e33e04f2))
* the server plans how zips, zip links and the consume folder's folders become models ([#563](https://github.com/TautvydasDerzinskas/Thingport/issues/563)) ([3a29075](https://github.com/TautvydasDerzinskas/Thingport/commit/3a290751b55390b5af64ea1b935f14eaf53f3b84))
* the storage browser finds, sizes and acts on files ([#566](https://github.com/TautvydasDerzinskas/Thingport/issues/566)) ([17a0387](https://github.com/TautvydasDerzinskas/Thingport/commit/17a0387c64d9fed81a7a98fddfbeb8471ce54cad))
* the upload picker takes any file, and sliced files show their slicer's picture ([#530](https://github.com/TautvydasDerzinskas/Thingport/issues/530)) ([57784e8](https://github.com/TautvydasDerzinskas/Thingport/commit/57784e8a7d728fe56ef9ae512d4f499fe945c622))
* uploaded zips are read on the server, with one "Import as" choice for files, folders and zips ([#564](https://github.com/TautvydasDerzinskas/Thingport/issues/564)) ([7b85ee1](https://github.com/TautvydasDerzinskas/Thingport/commit/7b85ee13ae8f87a1ca5c0923c8233b3f2e88b23e))

# [thingport-backend-v1.9.1](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.9.0...thingport-backend-v1.9.1) (2026-12-09)


### Bug Fixes

* **printables:** import with the user's Printables sign-in, now that its files need one ([7705b61](https://github.com/TautvydasDerzinskas/Thingport/commit/7705b6184239c0f5ed1604236021336f6b14e2a0)), closes [#541](https://github.com/TautvydasDerzinskas/Thingport/issues/541)
* **printables:** show on its tile whether Thingport has the user's Printables sign-in ([ffe66c4](https://github.com/TautvydasDerzinskas/Thingport/commit/ffe66c4386cac01442eb1403fe9546f3336b4b76))

# [thingport-backend-v1.9.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.8.0...thingport-backend-v1.9.0) (2026-12-07)


### Bug Fixes

* a model's first generated thumbnail is a journal placement, committed with its flag ([#487](https://github.com/TautvydasDerzinskas/Thingport/issues/487)) ([e93f5bc](https://github.com/TautvydasDerzinskas/Thingport/commit/e93f5bcaf55b2bc12677304b6322dba566524f38))
* a print check ending while its model is read answers checking; the licence test waits for its file ([#494](https://github.com/TautvydasDerzinskas/Thingport/issues/494)) ([77ad544](https://github.com/TautvydasDerzinskas/Thingport/commit/77ad544c7e5533c24b2f8a0abfb1d1e76d320a88))
* **adapter:** read conditions, lists, quotes and build items as the slicers do ([#508](https://github.com/TautvydasDerzinskas/Thingport/issues/508)) ([235a7da](https://github.com/TautvydasDerzinskas/Thingport/commit/235a7da4429fc1182792615b18044a9227c9d73b))
* an older answer never undoes a newer change ([#492](https://github.com/TautvydasDerzinskas/Thingport/issues/492)) ([a03541f](https://github.com/TautvydasDerzinskas/Thingport/commit/a03541ffffb16b397213343ef9216d2876ab7e3e))
* consume checks a file again before removing it; a kept file is named apart from the plates ([#490](https://github.com/TautvydasDerzinskas/Thingport/issues/490)) ([7dbb328](https://github.com/TautvydasDerzinskas/Thingport/commit/7dbb328a73922ac15af2cdb195504281275645e8))
* copies and Migrate's library importer save a model's files in its one create ([#485](https://github.com/TautvydasDerzinskas/Thingport/issues/485)) ([2fd7e65](https://github.com/TautvydasDerzinskas/Thingport/commit/2fd7e6555c5973245256f1d5324a3b129551f2d7))
* every other model writer takes its turn, a guard checks they do, and a stop lets saves finish ([#474](https://github.com/TautvydasDerzinskas/Thingport/issues/474)) ([ffcfe4d](https://github.com/TautvydasDerzinskas/Thingport/commit/ffcfe4d04c88b5285eb015121a41b2fd7ee7ac00))
* **mcp:** keep Studio designs one permission, so tokens get Studio tools added later ([ff22822](https://github.com/TautvydasDerzinskas/Thingport/commit/ff228225e9fab5548ea76288e954be4731916f0f))
* moves and pictures take their model's turn ([#472](https://github.com/TautvydasDerzinskas/Thingport/issues/472)) ([57cc252](https://github.com/TautvydasDerzinskas/Thingport/commit/57cc2521172a26648e12d7ead49aaad071d72e0f))
* one writer per model, for plates, supporting files and LICENSE.txt ([#471](https://github.com/TautvydasDerzinskas/Thingport/issues/471)) ([79e8eb7](https://github.com/TautvydasDerzinskas/Thingport/commit/79e8eb7c681a41a9c6a40035ce82407d9b83475a))
* **publish:** count a description as the site gets it; keep the words of raw HTML blocks ([#507](https://github.com/TautvydasDerzinskas/Thingport/issues/507)) ([f2bb085](https://github.com/TautvydasDerzinskas/Thingport/commit/f2bb08522dd75d6938d5976d168b026f5493fe56))
* publishing merges objects that print into each other, on every site taking print profiles ([#484](https://github.com/TautvydasDerzinskas/Thingport/issues/484)) ([af1714a](https://github.com/TautvydasDerzinskas/Thingport/commit/af1714acd98c5511827e3dcb497b50d8a63f6cfc))
* **publish:** read each file where it is as it's sent; refuse a description of only pictures ([#498](https://github.com/TautvydasDerzinskas/Thingport/issues/498)) ([f35835a](https://github.com/TautvydasDerzinskas/Thingport/commit/f35835a31259ded356499ebc29faeb217f15b687))
* save dashboards whose trending panel lists more than 20 providers ([#452](https://github.com/TautvydasDerzinskas/Thingport/issues/452)) ([12315e0](https://github.com/TautvydasDerzinskas/Thingport/commit/12315e06fdfda157ff6eafd2c3d59c5e71d045c7))
* stage uploads on the storage disk, and store supporting files before their rows ([#476](https://github.com/TautvydasDerzinskas/Thingport/issues/476)) ([134833b](https://github.com/TautvydasDerzinskas/Thingport/commit/134833b04b0104af16377b8ba47f80ce56ada48e))
* store a new model whole or not at all, and swap a repair's plates in one commit ([#483](https://github.com/TautvydasDerzinskas/Thingport/issues/483)) ([26d8679](https://github.com/TautvydasDerzinskas/Thingport/commit/26d8679be68dcbbd500d651cf47f57fdb4b90ecd))
* store plates before their rows, move and remove files through the journal, and make the claim a leaf ([#481](https://github.com/TautvydasDerzinskas/Thingport/issues/481)) ([63ebc57](https://github.com/TautvydasDerzinskas/Thingport/commit/63ebc571202395355e3376bf4f76dfc568d33fb3))
* **studio:** address review of plate hiding and the panel resize ([877ad51](https://github.com/TautvydasDerzinskas/Thingport/commit/877ad5140a502286d83977bc439e7a666477c043))
* **studio:** name the nozzle variant in 3MFs made for a Bambu printer ([#461](https://github.com/TautvydasDerzinskas/Thingport/issues/461)) ([799f10a](https://github.com/TautvydasDerzinskas/Thingport/commit/799f10aeeb8b31b7a4fc56c08816ec28cc0dbf1f))
* **studio:** write touching bodies as one multi-part object in 3MFs ([#463](https://github.com/TautvydasDerzinskas/Thingport/issues/463)) ([a0745b4](https://github.com/TautvydasDerzinskas/Thingport/commit/a0745b4e2f55140d1138a3db46bbc1b8751208a0)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50)
* **tools:** a lent model shuts the moment its writer stops letting people print theirs ([#517](https://github.com/TautvydasDerzinskas/Thingport/issues/517)) ([438c227](https://github.com/TautvydasDerzinskas/Thingport/commit/438c227c0f07be7670f323040daa20d1582bfc32))
* YouMagine leaves out the junk a computer left beside a design's files ([#505](https://github.com/TautvydasDerzinskas/Thingport/issues/505)) ([d0e8a45](https://github.com/TautvydasDerzinskas/Thingport/commit/d0e8a4556f31fa247cac62618cfc053b68bc8464))


### Features

* add, rename and change the role of a model's files, one request each ([#499](https://github.com/TautvydasDerzinskas/Thingport/issues/499)) ([2eb4504](https://github.com/TautvydasDerzinskas/Thingport/commit/2eb45043ffb132b145d67fb3420ccf2d415a4738))
* allow admins to disable email/password auth ([#459](https://github.com/TautvydasDerzinskas/Thingport/issues/459)) ([087fb20](https://github.com/TautvydasDerzinskas/Thingport/commit/087fb2027a317cf7171cea8fd5c6fbdf6d1651df))
* **authors:** let an admin edit an author's name, bio and links    ([#506](https://github.com/TautvydasDerzinskas/Thingport/issues/506)) ([aa43bcd](https://github.com/TautvydasDerzinskas/Thingport/commit/aa43bcd5255b895557949f6efabeafaf7932f6a7))
* **chats:** join public rooms on connected instances ([#479](https://github.com/TautvydasDerzinskas/Thingport/issues/479)) ([d3b980d](https://github.com/TautvydasDerzinskas/Thingport/commit/d3b980d9a2ead5a11f30807ceb8d26eaa002129e))
* import from Redpah, its free models and the ones you bought, and your likes ([#503](https://github.com/TautvydasDerzinskas/Thingport/issues/503)) ([cd60217](https://github.com/TautvydasDerzinskas/Thingport/commit/cd60217cbf25a981a7191f9d405c6c107e7f74e1))
* import from YouMagine, its free, giveaway and bought designs, and your wishlist ([#502](https://github.com/TautvydasDerzinskas/Thingport/issues/502)) ([fe505a0](https://github.com/TautvydasDerzinskas/Thingport/commit/fe505a0629ee51a19098f848416f5b0e4b5e8f76))
* **makeronline:** give each print profile its title and the model's description ([#493](https://github.com/TautvydasDerzinskas/Thingport/issues/493)) ([d6e9f41](https://github.com/TautvydasDerzinskas/Thingport/commit/d6e9f41446242b8d2d54115a167024c1c8c34c2d))
* manage supporting files on the model page and in Edit model ([#516](https://github.com/TautvydasDerzinskas/Thingport/issues/516)) ([3a53bec](https://github.com/TautvydasDerzinskas/Thingport/commit/3a53beccc9c28240cf6e200c9b7604a877ba0606))
* **models:** allow renaming model files ([#457](https://github.com/TautvydasDerzinskas/Thingport/issues/457)) ([989e491](https://github.com/TautvydasDerzinskas/Thingport/commit/989e49106d8a3096913661d454325115c5388879))
* **models:** record completed prints from the model page ([#504](https://github.com/TautvydasDerzinskas/Thingport/issues/504)) ([3f63e4a](https://github.com/TautvydasDerzinskas/Thingport/commit/3f63e4a17644e2c56854dc91c4142ae30aa07755))
* **models:** show whether a model is printed, and ask after a download ([#509](https://github.com/TautvydasDerzinskas/Thingport/issues/509)) ([1787fe9](https://github.com/TautvydasDerzinskas/Thingport/commit/1787fe9d13004329d6c19bac71ea88228bb2daba))
* **publish:** make eufyMake Studio projects in the 3MF check ([#486](https://github.com/TautvydasDerzinskas/Thingport/issues/486)) ([841fe1e](https://github.com/TautvydasDerzinskas/Thingport/commit/841fe1e9eb8a78639e8c0a29fad8c1e28ffe39b0))
* **publish:** publish models to Creality Cloud ([#467](https://github.com/TautvydasDerzinskas/Thingport/issues/467)) ([3a672a2](https://github.com/TautvydasDerzinskas/Thingport/commit/3a672a2f445df548f362a153b428324b078fb18d)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50) [#468](https://github.com/TautvydasDerzinskas/Thingport/issues/468)
* **publish:** publish models to eufyMake ([#488](https://github.com/TautvydasDerzinskas/Thingport/issues/488)) ([01e255b](https://github.com/TautvydasDerzinskas/Thingport/commit/01e255b88a1ecb366b0fb08a70e5417f9f92e43f)), closes [#498](https://github.com/TautvydasDerzinskas/Thingport/issues/498)
* **publish:** publish models to MakerOnline ([#491](https://github.com/TautvydasDerzinskas/Thingport/issues/491)) ([b8bb378](https://github.com/TautvydasDerzinskas/Thingport/commit/b8bb378e226920c8055d9dc4ad8b52b9ab0ea4a6))
* **publish:** publish models to MakerWorld ([#465](https://github.com/TautvydasDerzinskas/Thingport/issues/465)) ([3611ce1](https://github.com/TautvydasDerzinskas/Thingport/commit/3611ce1b758c10c8482fbfb21eb03642d757fbe3)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50)
* **publish:** publish models to NexPrint ([#469](https://github.com/TautvydasDerzinskas/Thingport/issues/469)) ([636881a](https://github.com/TautvydasDerzinskas/Thingport/commit/636881a0faddca6cf09dc0009cd4c761d816c70d)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50) [#468](https://github.com/TautvydasDerzinskas/Thingport/issues/468)
* **publish:** publish models to Printables ([#466](https://github.com/TautvydasDerzinskas/Thingport/issues/466)) ([2d01de2](https://github.com/TautvydasDerzinskas/Thingport/commit/2d01de2502ff389b67da5fb633e6029a6bb56de3)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50)
* **publish:** publish models to QIDI Maker ([#473](https://github.com/TautvydasDerzinskas/Thingport/issues/473)) ([1d6e3ca](https://github.com/TautvydasDerzinskas/Thingport/commit/1d6e3ca015154200e30e94e6545d99d590bc110a))
* **publish:** publish models to Snapmaker Space ([#480](https://github.com/TautvydasDerzinskas/Thingport/issues/480)) ([316ea38](https://github.com/TautvydasDerzinskas/Thingport/commit/316ea388c1c4fe66776eddfc3e26f3166028f9f2))
* **publish:** publish models to Thingiverse ([#496](https://github.com/TautvydasDerzinskas/Thingport/issues/496)) ([35c3738](https://github.com/TautvydasDerzinskas/Thingport/commit/35c3738db9934f7ce821bf3cf396bbf51cb93dbd))
* **publish:** publish models to VoxelShare ([#475](https://github.com/TautvydasDerzinskas/Thingport/issues/475)) ([971a7ba](https://github.com/TautvydasDerzinskas/Thingport/commit/971a7ba9faf77d6714053bb20d98142890f5e98c))
* **publish:** show a model's pages on other sites, beside its source ([#464](https://github.com/TautvydasDerzinskas/Thingport/issues/464)) ([6189c10](https://github.com/TautvydasDerzinskas/Thingport/commit/6189c1086537809915dc6afab617f9e9b3b1c584)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50)
* **studio:** name new designs, pick the plate a saved model is pictured by, delete full plates ([3074af7](https://github.com/TautvydasDerzinskas/Thingport/commit/3074af732ccc55a26bdec19fe11402ccef61e9d4))
* **studio:** organize designs into print profiles ([#460](https://github.com/TautvydasDerzinskas/Thingport/issues/460)) ([7864811](https://github.com/TautvydasDerzinskas/Thingport/commit/786481164eaa03b60c13cf3721da0c4fff57084e))
* **studio:** reorder build plates and hide them from saves and exports ([5d8b120](https://github.com/TautvydasDerzinskas/Thingport/commit/5d8b1202f53e6f11d0634047c6a922a8559c0f95))
* **thingiverse:** each user can connect their own Thingiverse account ([#495](https://github.com/TautvydasDerzinskas/Thingport/issues/495)) ([1f60324](https://github.com/TautvydasDerzinskas/Thingport/commit/1f603241d4abdd3036bd6a2f211499b494a48752))
* **tools:** bookmark tools in the sidebar ([#478](https://github.com/TautvydasDerzinskas/Thingport/issues/478)) ([028245e](https://github.com/TautvydasDerzinskas/Thingport/commit/028245e3411bdbb0b6fbdb26fc608ad514a32da8))
* **tools:** let people help with each other's shared tool entries and lend their models ([#512](https://github.com/TautvydasDerzinskas/Thingport/issues/512)) ([1c213a9](https://github.com/TautvydasDerzinskas/Thingport/commit/1c213a9d00dc96e5e120c530b268160facabeb38))

# [thingport-backend-v1.8.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.7.0...thingport-backend-v1.8.0) (2026-11-23)


### Bug Fixes

* a delete removes all of a model, and a tool's file stays ([#423](https://github.com/TautvydasDerzinskas/Thingport/issues/423)) ([876f1d2](https://github.com/TautvydasDerzinskas/Thingport/commit/876f1d2e032b037f87f6db3f11340810290c7a62))
* accept a category suggestion when that category has a model of the same name ([#431](https://github.com/TautvydasDerzinskas/Thingport/issues/431)) ([430f56d](https://github.com/TautvydasDerzinskas/Thingport/commit/430f56db523df1ccf8951c384b3cdcc3138cd63f))
* download names and zip paths come out right ([#419](https://github.com/TautvydasDerzinskas/Thingport/issues/419)) ([0ca8059](https://github.com/TautvydasDerzinskas/Thingport/commit/0ca8059809f9ee2f68135403e8ded123add70ec7))
* mark the session cookie Secure behind an HTTPS reverse proxy ([#364](https://github.com/TautvydasDerzinskas/Thingport/issues/364)) ([4ec1d87](https://github.com/TautvydasDerzinskas/Thingport/commit/4ec1d871d208f62fb9e8958128e661137d80c092))
* one rule for file names, and junk left out on the server ([#408](https://github.com/TautvydasDerzinskas/Thingport/issues/408)) ([a6d2887](https://github.com/TautvydasDerzinskas/Thingport/commit/a6d28875177f18364442bd2a1a3d559937e91948))
* one table of file kinds ([#409](https://github.com/TautvydasDerzinskas/Thingport/issues/409)) ([3394982](https://github.com/TautvydasDerzinskas/Thingport/commit/3394982c50ef92b6662cbfe72e351be2ca7d6ece))
* only a missing file counts as missing, and a repair keeps the rest ([#421](https://github.com/TautvydasDerzinskas/Thingport/issues/421)) ([260489f](https://github.com/TautvydasDerzinskas/Thingport/commit/260489f3bf3377a8e0673768a8939dfe51ffed81))
* preview 3MFs whose model isn't named 3D/3dmodel.model ([#361](https://github.com/TautvydasDerzinskas/Thingport/issues/361)) ([7628c53](https://github.com/TautvydasDerzinskas/Thingport/commit/7628c536664b5008e207958322e5bb688a4ceaf9)), closes [#360](https://github.com/TautvydasDerzinskas/Thingport/issues/360)
* refine Studio chat, Filament Shelf swatches, and Notes visibility ([#426](https://github.com/TautvydasDerzinskas/Thingport/issues/426)) ([c72c214](https://github.com/TautvydasDerzinskas/Thingport/commit/c72c214da14a1a7d03331c98cd885ea4be699ed8))
* **studio:** load 3MF build plates on demand ([#400](https://github.com/TautvydasDerzinskas/Thingport/issues/400)) ([2114d0d](https://github.com/TautvydasDerzinskas/Thingport/commit/2114d0d52aa7236bab72a503e9aed62da2243155))
* **studio:** send the assistant's tool schemas to Claude as JSON Schema 2020-12 ([#434](https://github.com/TautvydasDerzinskas/Thingport/issues/434)) ([9244067](https://github.com/TautvydasDerzinskas/Thingport/commit/9244067674357dd78646ed3eb55b4dbad0be6a1e))


### Features

* a partner's files and the SDK's related files say what each is ([#427](https://github.com/TautvydasDerzinskas/Thingport/issues/427)) ([2771417](https://github.com/TautvydasDerzinskas/Thingport/commit/27714179e90cc3965bc7765f813a4fe9e7bd1fd9))
* add Filament shelf, the household's spools and the filaments each model needs ([#374](https://github.com/TautvydasDerzinskas/Thingport/issues/374)) ([9eb289d](https://github.com/TautvydasDerzinskas/Thingport/commit/9eb289dc5ceb7e4faa1f9f634fad5fbe358771e1)), closes [#366](https://github.com/TautvydasDerzinskas/Thingport/issues/366) [#263](https://github.com/TautvydasDerzinskas/Thingport/issues/263) [#367](https://github.com/TautvydasDerzinskas/Thingport/issues/367) [#341](https://github.com/TautvydasDerzinskas/Thingport/issues/341) [#264](https://github.com/TautvydasDerzinskas/Thingport/issues/264) [#375](https://github.com/TautvydasDerzinskas/Thingport/issues/375)
* add Notes tool for model previews ([#394](https://github.com/TautvydasDerzinskas/Thingport/issues/394)) ([b18e088](https://github.com/TautvydasDerzinskas/Thingport/commit/b18e0886c9ce922b8f948b0921473808bd09eded))
* model data carries each file's kind and its supporting files ([#425](https://github.com/TautvydasDerzinskas/Thingport/issues/425)) ([2dd6100](https://github.com/TautvydasDerzinskas/Thingport/commit/2dd61007196b9ff44ec9623b74a22c5007fee6bd))
* open a model's supporting files in place ([#430](https://github.com/TautvydasDerzinskas/Thingport/issues/430)) ([d161f79](https://github.com/TautvydasDerzinskas/Thingport/commit/d161f79f61936c681d83c227e3af6cee4033d272))
* see, download and send a model's supporting files ([#428](https://github.com/TautvydasDerzinskas/Thingport/issues/428)) ([53316e2](https://github.com/TautvydasDerzinskas/Thingport/commit/53316e2323095b7582f62ae1ff2fc12908bca084))
* share a print queue, send files to your printer, and run tools from a model's page ([#365](https://github.com/TautvydasDerzinskas/Thingport/issues/365)) ([c5051f7](https://github.com/TautvydasDerzinskas/Thingport/commit/c5051f7ec0aae2a27e43edc752e55649977880f0)), closes [#366](https://github.com/TautvydasDerzinskas/Thingport/issues/366) [#263](https://github.com/TautvydasDerzinskas/Thingport/issues/263) [#367](https://github.com/TautvydasDerzinskas/Thingport/issues/367) [#341](https://github.com/TautvydasDerzinskas/Thingport/issues/341)
* show the first gallery picture on model cards, and pick it in Edit model ([#382](https://github.com/TautvydasDerzinskas/Thingport/issues/382)) ([2534874](https://github.com/TautvydasDerzinskas/Thingport/commit/253487461a8b307c48fb22444fd4f89cd1849d66)), closes [#368](https://github.com/TautvydasDerzinskas/Thingport/issues/368)
* sort models by name and reverse list order ([#393](https://github.com/TautvydasDerzinskas/Thingport/issues/393)) ([ea813ae](https://github.com/TautvydasDerzinskas/Thingport/commit/ea813ae1ff5f4c11fcadae02107a34fc218cb209))
* **studio:** add build plates and printer-aware 3MF workflows ([#395](https://github.com/TautvydasDerzinskas/Thingport/issues/395)) ([9fada10](https://github.com/TautvydasDerzinskas/Thingport/commit/9fada10fcaa0c0af78ed8ac77a75247006e8c1fd)), closes [#396](https://github.com/TautvydasDerzinskas/Thingport/issues/396)
* **studio:** add plate exports and simplify design actions ([#417](https://github.com/TautvydasDerzinskas/Thingport/issues/417)) ([cc54cf5](https://github.com/TautvydasDerzinskas/Thingport/commit/cc54cf566df29a2f7b13ffbcd51ec14bcd03d9de))
* **studio:** print profiles for designs, saved into the 3MF and shown as a model's print profile ([#422](https://github.com/TautvydasDerzinskas/Thingport/issues/422)) ([3ca70fb](https://github.com/TautvydasDerzinskas/Thingport/commit/3ca70fbfc71373872b4cbeb9e496d5300ccdd61f)), closes [#424](https://github.com/TautvydasDerzinskas/Thingport/issues/424)
* **tools:** add the 3D Printing Wiki ([#420](https://github.com/TautvydasDerzinskas/Thingport/issues/420)) ([8e00ed8](https://github.com/TautvydasDerzinskas/Thingport/commit/8e00ed855281604c728bae304160992ec312de07))
* **tools:** allow administrators to disable installed tools ([#413](https://github.com/TautvydasDerzinskas/Thingport/issues/413)) ([90779cc](https://github.com/TautvydasDerzinskas/Thingport/commit/90779cc8e830e27fbfacb2ffcd4c48e6864bd5ed))
* **tools:** queue prints from a model grid or the print queue's own board ([#429](https://github.com/TautvydasDerzinskas/Thingport/issues/429)) ([64ef296](https://github.com/TautvydasDerzinskas/Thingport/commit/64ef296841211915259fc4bd0ed5b391e1548148))

# [thingport-backend-v1.7.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.6.0...thingport-backend-v1.7.0) (2026-11-15)


### Bug Fixes

* **nexprint:** take the models some have "C" ids for, and their print profiles ([be26167](https://github.com/TautvydasDerzinskas/Thingport/commit/be2616776ff42cafb6c7651e70c0633b5ce70df6))
* **qidimaker:** never cut a zip entry short when the bytes after its end are unclear ([#342](https://github.com/TautvydasDerzinskas/Thingport/issues/342)) ([af9bc3e](https://github.com/TautvydasDerzinskas/Thingport/commit/af9bc3e84a725e8e5f3477f1327e7f84275be2d8))
* take Snapmaker's new not-found code for a missing model, not a failed read ([#349](https://github.com/TautvydasDerzinskas/Thingport/issues/349)) ([5fa8ded](https://github.com/TautvydasDerzinskas/Thingport/commit/5fa8ded7dae2f6651b8591d50755271aee7ff4e7))
* turn rotated parts the right way in the 3D preview and pictures ([#309](https://github.com/TautvydasDerzinskas/Thingport/issues/309)) ([d0ee6b6](https://github.com/TautvydasDerzinskas/Thingport/commit/d0ee6b6fc74f4761d6f838e59b413d1b0d2e2534))


### Features

* achievements, badges on My models for what people do in Thingport ([#324](https://github.com/TautvydasDerzinskas/Thingport/issues/324)) ([310a841](https://github.com/TautvydasDerzinskas/Thingport/commit/310a8416ac5dd57f2692a83718b537174ec30386))
* add QIDI Studio support ([#326](https://github.com/TautvydasDerzinskas/Thingport/issues/326)) ([531ce39](https://github.com/TautvydasDerzinskas/Thingport/commit/531ce3912d4dbe346c76d47dfd2b2f7bfbb1eb13))
* **admin:** migrate from another Thingport or Manyfold instance ([#325](https://github.com/TautvydasDerzinskas/Thingport/issues/325)) ([e00630a](https://github.com/TautvydasDerzinskas/Thingport/commit/e00630ada5c9cbaa68a83653971a14e95af8c9c4)), closes [#331](https://github.com/TautvydasDerzinskas/Thingport/issues/331) [#332](https://github.com/TautvydasDerzinskas/Thingport/issues/332)
* **extension:** open MakerWorld's own puzzle during imports, and carry on once it's solved ([#354](https://github.com/TautvydasDerzinskas/Thingport/issues/354)) ([50448ee](https://github.com/TautvydasDerzinskas/Thingport/commit/50448ee436acb44927106e52fa5feec21150ca08)), closes [#355](https://github.com/TautvydasDerzinskas/Thingport/issues/355)
* find your printers in Creality, Snapmaker, Flashforge and Anycubic accounts, with two small fixes ([#348](https://github.com/TautvydasDerzinskas/Thingport/issues/348)) ([0794dbe](https://github.com/TautvydasDerzinskas/Thingport/commit/0794dbebab06d891323aa5e100298e1c00e68bb6))
* free up space in Administration → Storage, with each model's 3D previews in its folder ([#323](https://github.com/TautvydasDerzinskas/Thingport/issues/323)) ([92ebf97](https://github.com/TautvydasDerzinskas/Thingport/commit/92ebf975f146ded83a6a8f6f0bbaf4d7e4e3f604))
* Grab's Download adapted, made for your slicer and printer, on more sites ([#311](https://github.com/TautvydasDerzinskas/Thingport/issues/311)) ([ad7ac4d](https://github.com/TautvydasDerzinskas/Thingport/commit/ad7ac4dc9f9a79318d7716ad44977f4c1da9833f)), closes [#313](https://github.com/TautvydasDerzinskas/Thingport/issues/313) [#320](https://github.com/TautvydasDerzinskas/Thingport/issues/320)
* import eufyMake's print files as print profiles ([#322](https://github.com/TautvydasDerzinskas/Thingport/issues/322)) ([6690fa3](https://github.com/TautvydasDerzinskas/Thingport/commit/6690fa3691bccf728f8aecbc3019eb4be62f45bb))
* import from QIDI Maker, its QIDI Studio print profiles, collections and likes ([#340](https://github.com/TautvydasDerzinskas/Thingport/issues/340)) ([9357f40](https://github.com/TautvydasDerzinskas/Thingport/commit/9357f4068fa2c88753dd411fdf59a4bcfe8bd67e)), closes [#profileId-](https://github.com/TautvydasDerzinskas/Thingport/issues/profileId-)
* import from Snapmaker Space's China site ([#350](https://github.com/TautvydasDerzinskas/Thingport/issues/350)) ([305a911](https://github.com/TautvydasDerzinskas/Thingport/commit/305a9112fac981c8547227ea3bafc97d40fcf0ac))
* import from VoxelShare, with Flash Studio support and its China site ([#343](https://github.com/TautvydasDerzinskas/Thingport/issues/343)) ([3b49cd5](https://github.com/TautvydasDerzinskas/Thingport/commit/3b49cd5eb30623d392d73389c623be1bef32a627)), closes [#profileId-](https://github.com/TautvydasDerzinskas/Thingport/issues/profileId-) [#344](https://github.com/TautvydasDerzinskas/Thingport/issues/344) [#345](https://github.com/TautvydasDerzinskas/Thingport/issues/345) [#347](https://github.com/TautvydasDerzinskas/Thingport/issues/347)
* keep the folders a model's files came in ([#301](https://github.com/TautvydasDerzinskas/Thingport/issues/301)) ([cc88a34](https://github.com/TautvydasDerzinskas/Thingport/commit/cc88a340233a441bb745b91ee0432ac5bd48730b))
* let one collection sync with several provider collections, each with its own settings ([#302](https://github.com/TautvydasDerzinskas/Thingport/issues/302)) ([5bd6db8](https://github.com/TautvydasDerzinskas/Thingport/commit/5bd6db89c14712e82a0c612a928e1048b28c5c4b)), closes [#70](https://github.com/TautvydasDerzinskas/Thingport/issues/70)
* **migrate:** walk through making an old instance's dump and storage copy ([#351](https://github.com/TautvydasDerzinskas/Thingport/issues/351)) ([dbf4031](https://github.com/TautvydasDerzinskas/Thingport/commit/dbf40313905927614d9fc63d8704181c276766a7))
* put an Open button on the toast after a tool saves a model ([#299](https://github.com/TautvydasDerzinskas/Thingport/issues/299)) ([be3455c](https://github.com/TautvydasDerzinskas/Thingport/commit/be3455c87d17d2db62448fbce99235306938b5fd))
* tell people when a newer Thingport Bridge is out, and make updating it safe on macOS ([#300](https://github.com/TautvydasDerzinskas/Thingport/issues/300)) ([9dd36de](https://github.com/TautvydasDerzinskas/Thingport/commit/9dd36de9d1260840c8f3d15707986536a7f51119))

# [thingport-backend-v1.6.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.5.0...thingport-backend-v1.6.0) (2026-11-10)


### Bug Fixes

* let connected instances turn on when nothing reaches the Public URL, connecting through links ([#270](https://github.com/TautvydasDerzinskas/Thingport/issues/270)) ([223772f](https://github.com/TautvydasDerzinskas/Thingport/commit/223772f4b473d1bb08690aa40704b558c2274aa5))
* offer Creality Print Bridge fallback for HTTPS model imports ([#287](https://github.com/TautvydasDerzinskas/Thingport/issues/287)) ([b1b6a8e](https://github.com/TautvydasDerzinskas/Thingport/commit/b1b6a8e1a625ba0942ffafae9271e0ee6a746e55))
* offer the print profiles a library model still lacks in Grab, adding only those ([#273](https://github.com/TautvydasDerzinskas/Thingport/issues/273)) ([e5aa078](https://github.com/TautvydasDerzinskas/Thingport/commit/e5aa07869f1ccaf855615fa17b0ee47d60aba410))
* open each page at the top, and shorten the README with picture links ([#271](https://github.com/TautvydasDerzinskas/Thingport/issues/271)) ([1c8ef04](https://github.com/TautvydasDerzinskas/Thingport/commit/1c8ef0467c2fa9dfde3b372e79897d969479f683))
* take PIXUP's free models into an empty cart and finish their $0 checkout ([#289](https://github.com/TautvydasDerzinskas/Thingport/issues/289)) ([61fba80](https://github.com/TautvydasDerzinskas/Thingport/commit/61fba80b160c0664d4d478fd790f67c531c63cc9))


### Features

* add Russian, Ukrainian and Belarusian translations ([#280](https://github.com/TautvydasDerzinskas/Thingport/issues/280)) ([1f6d151](https://github.com/TautvydasDerzinskas/Thingport/commit/1f6d151a89cd28f61a4d11547111391ab3728cea))
* connected instances, so partners' people and models show on Explore and can be copied ([#257](https://github.com/TautvydasDerzinskas/Thingport/issues/257)) ([ce51428](https://github.com/TautvydasDerzinskas/Thingport/commit/ce51428116b18c24e81afcca35164d554a8eccd2))
* copy a model whole, with its category, source, print profiles and pictures ([#278](https://github.com/TautvydasDerzinskas/Thingport/issues/278)) ([2496db9](https://github.com/TautvydasDerzinskas/Thingport/commit/2496db900b7c8f7f68927261415efe979b935be6))
* delete a user's models from the Users page, and drop Administration → Triggers ([#250](https://github.com/TautvydasDerzinskas/Thingport/issues/250)) ([b82ff70](https://github.com/TautvydasDerzinskas/Thingport/commit/b82ff702e3f30afcf0452e8a60c69a33ab0e1ca6))
* import from 3DExport, its free and bought models, and your own or anyone's collections ([#291](https://github.com/TautvydasDerzinskas/Thingport/issues/291)) ([67ce520](https://github.com/TautvydasDerzinskas/Thingport/commit/67ce5209bfa475a2572816aeed043eb9982acc7c))
* import from Fab365, its free and owned models, and your favourites ([#288](https://github.com/TautvydasDerzinskas/Thingport/issues/288)) ([1cc138f](https://github.com/TautvydasDerzinskas/Thingport/commit/1cc138f06b9ca82f1d1daa772f8e6b9b5ffbe3a6))
* import from PIXUP, its free and bought models, and anyone's wishlists and collections ([#284](https://github.com/TautvydasDerzinskas/Thingport/issues/284)) ([ee96edf](https://github.com/TautvydasDerzinskas/Thingport/commit/ee96edf95b13e1523346f920a05b53b4b1ae58be))
* keep each model's licence, filter by what it allows, and write LICENSE.txt beside its files ([#286](https://github.com/TautvydasDerzinskas/Thingport/issues/286)) ([f12074a](https://github.com/TautvydasDerzinskas/Thingport/commit/f12074ae04ea54acd452f67cadf42e32639908ad)), closes [#285](https://github.com/TautvydasDerzinskas/Thingport/issues/285)
* open earlier releases' notes from What's new, and go back to the latest ([#274](https://github.com/TautvydasDerzinskas/Thingport/issues/274)) ([8f53587](https://github.com/TautvydasDerzinskas/Thingport/commit/8f535874b0cc11face072b79161a2e926a380088))
* profiles with avatars, covers, links and public models on Explore ([#251](https://github.com/TautvydasDerzinskas/Thingport/issues/251)) ([5fe0d7d](https://github.com/TautvydasDerzinskas/Thingport/commit/5fe0d7d7ca5020a322120ecb989c9758caf8750a))
* share a collection with the people you pick, beside private and public ([#281](https://github.com/TautvydasDerzinskas/Thingport/issues/281)) ([c0ced05](https://github.com/TautvydasDerzinskas/Thingport/commit/c0ced05c8e9f5ef5090b25e7e49b5f322b306148)), closes [#282](https://github.com/TautvydasDerzinskas/Thingport/issues/282)
* show Administration → Providers as cards, with sort, filters and bulk on/off ([#249](https://github.com/TautvydasDerzinskas/Thingport/issues/249)) ([34f3b6a](https://github.com/TautvydasDerzinskas/Thingport/commit/34f3b6ae4e5b5552dba9433a013ba35f459e0456))
* show print profiles on the model page, with their times, filament and plates ([#277](https://github.com/TautvydasDerzinskas/Thingport/issues/277)) ([7641678](https://github.com/TautvydasDerzinskas/Thingport/commit/7641678d880d1978f2819bdf9891ae023f2c61b3))
* **web:** a landing page built around the demo video, and "Thingport instance" wherever a server is meant ([#276](https://github.com/TautvydasDerzinskas/Thingport/issues/276)) ([104cfe6](https://github.com/TautvydasDerzinskas/Thingport/commit/104cfe6f74ffc65bb8ab0dbbdd69bc9072ae464f))

# [thingport-backend-v1.5.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.4.0...thingport-backend-v1.5.0) (2026-11-05)


### Bug Fixes

* bring MakerWorld profiles in as their 3MF again, and offer them in Grab's panel ([#241](https://github.com/TautvydasDerzinskas/Thingport/issues/241)) ([fd55957](https://github.com/TautvydasDerzinskas/Thingport/commit/fd559575385d6d3448c4e34b92ce361d7eb0ecc7))
* guard provider credentials and remote imports ([#151](https://github.com/TautvydasDerzinskas/Thingport/issues/151)) ([6b12b97](https://github.com/TautvydasDerzinskas/Thingport/commit/6b12b9727a60a1a86b1a6cb8ecee267367f0d97f))
* import bought Cults3D models, and offer them in Grab ([#236](https://github.com/TautvydasDerzinskas/Thingport/issues/236)) ([c1c30cb](https://github.com/TautvydasDerzinskas/Thingport/commit/c1c30cb9b733bce4dbdd12d39a5d5082aa397f16)), closes [#232](https://github.com/TautvydasDerzinskas/Thingport/issues/232)
* import your own Meshy posts on a free plan, and say which Meshy models a plan can't download ([#245](https://github.com/TautvydasDerzinskas/Thingport/issues/245)) ([e1933d0](https://github.com/TautvydasDerzinskas/Thingport/commit/e1933d0e8c83be0ebe752f67144188ab33c5d580))


### Features

* a persistent import queue, with its own modal and top-bar indicator ([#218](https://github.com/TautvydasDerzinskas/Thingport/issues/218)) ([6392e77](https://github.com/TautvydasDerzinskas/Thingport/commit/6392e773edd49e966fa5f015a39840aeec568ed8)), closes [#169](https://github.com/TautvydasDerzinskas/Thingport/issues/169)
* add chats to social features, with direct messages and rooms ([#238](https://github.com/TautvydasDerzinskas/Thingport/issues/238)) ([e714fe2](https://github.com/TautvydasDerzinskas/Thingport/commit/e714fe206d74819c198a3129b184293ae27c2f15))
* add Claude as an AI, through Anthropic's own API ([#233](https://github.com/TautvydasDerzinskas/Thingport/issues/233)) ([2d73475](https://github.com/TautvydasDerzinskas/Thingport/commit/2d73475d9701ac6acae819881306692991338887))
* add Studio, a CAD page an AI can drive ([#235](https://github.com/TautvydasDerzinskas/Thingport/issues/235)) ([9dab716](https://github.com/TautvydasDerzinskas/Thingport/commit/9dab71656e691cc499c0ab958e270f4bbe7cc2f0))
* import from Meshy, its community models and your own AI generations ([#240](https://github.com/TautvydasDerzinskas/Thingport/issues/240)) ([c7aaf4d](https://github.com/TautvydasDerzinskas/Thingport/commit/c7aaf4d4b1e281f433f3edc303678f12891d754c))
* import glTF models, packing a .gltf and its files into one .glb ([#212](https://github.com/TautvydasDerzinskas/Thingport/issues/212)) ([46744b7](https://github.com/TautvydasDerzinskas/Thingport/commit/46744b7a4ab8fc5cfe08ef5605a2a59d04edc444))
* link a model with no source to its page on a provider ([b2be095](https://github.com/TautvydasDerzinskas/Thingport/commit/b2be095880fe046e52d8546516a1fb587ee2ddbd))
* merge uploaded models into one, and assign a category to several at once ([#228](https://github.com/TautvydasDerzinskas/Thingport/issues/228)) ([b4f1b6a](https://github.com/TautvydasDerzinskas/Thingport/commit/b4f1b6a6f6e992edb02c5bf112666f39caba5c36))
* share collections between users, with an Explore page ([#237](https://github.com/TautvydasDerzinskas/Thingport/issues/237)) ([25d4d0d](https://github.com/TautvydasDerzinskas/Thingport/commit/25d4d0dee5cab07253616a7561ee87bce347c29b))
* turn Studio on for every instance, without STUDIO_ENABLED ([#243](https://github.com/TautvydasDerzinskas/Thingport/issues/243)) ([f7a3f73](https://github.com/TautvydasDerzinskas/Thingport/commit/f7a3f73e760286580ead0b92150650adc302e61e))
* **widgets:** offer community widgets from the checkout when run from one ([#226](https://github.com/TautvydasDerzinskas/Thingport/issues/226)) ([db10b26](https://github.com/TautvydasDerzinskas/Thingport/commit/db10b260ad2376f20ad54f89d17716dae2dbe78d))

# [thingport-backend-v1.4.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.3.1...thingport-backend-v1.4.0) (2026-10-30)


### Bug Fixes

* **backend:** Cults3D imports, when the sign-in is another account and when the zip holds a zip ([#181](https://github.com/TautvydasDerzinskas/Thingport/issues/181)) ([8a4268b](https://github.com/TautvydasDerzinskas/Thingport/commit/8a4268b0dadc08a0d887147c64c1eecce9430130))
* plain-HTTP instances ([#199](https://github.com/TautvydasDerzinskas/Thingport/issues/199)), MakerWorld scripts through an older Grab, and the page header ([#201](https://github.com/TautvydasDerzinskas/Thingport/issues/201)) ([b059936](https://github.com/TautvydasDerzinskas/Thingport/commit/b059936aa13d73f200d68d7727ba7984d9123879)), closes [#175](https://github.com/TautvydasDerzinskas/Thingport/issues/175)
* pre-release fixes for Grab, model colours and the regression pack ([#194](https://github.com/TautvydasDerzinskas/Thingport/issues/194)) ([0c8a532](https://github.com/TautvydasDerzinskas/Thingport/commit/0c8a53270c788907fdda706aba7b700f5f7acf5c))


### Features

* a model's own colours reach the slicer and its first picture ([#191](https://github.com/TautvydasDerzinskas/Thingport/issues/191)) ([0e1971f](https://github.com/TautvydasDerzinskas/Thingport/commit/0e1971fd0d0b12e612e83924670cce7d8f77cda5)), closes [#RRGGBBAA](https://github.com/TautvydasDerzinskas/Thingport/issues/RRGGBBAA)
* a script's other .scad files in the customizer, and naming what's missing ([#206](https://github.com/TautvydasDerzinskas/Thingport/issues/206)) ([9b0d677](https://github.com/TautvydasDerzinskas/Thingport/commit/9b0d677b6e0bb2cac72b9a5f8d394b4bb4de1b56))
* add CGTrader as new provider in Thingport ([#195](https://github.com/TautvydasDerzinskas/Thingport/issues/195)) ([7ca0a86](https://github.com/TautvydasDerzinskas/Thingport/commit/7ca0a866dc5bf9d5f8febaf9608831e493859b94))
* add generative scad scripts/models support + multicolors! ([0df9743](https://github.com/TautvydasDerzinskas/Thingport/commit/0df9743402807e95137c1f8d53ee26da93e2b3e2)), closes [#808080](https://github.com/TautvydasDerzinskas/Thingport/issues/808080)
* choose the sites the models list shows, behind its filter button ([#188](https://github.com/TautvydasDerzinskas/Thingport/issues/188)) ([d48c3c5](https://github.com/TautvydasDerzinskas/Thingport/commit/d48c3c582d78ad86aca308250310887643b26ebb))
* every MakerWorld parameter in the customizer, with colour, font and file pickers ([#205](https://github.com/TautvydasDerzinskas/Thingport/issues/205)) ([aa327c1](https://github.com/TautvydasDerzinskas/Thingport/commit/aa327c10e2390b22a1e4f044871e232583c07d81))
* find the models whose files are gone, and offer to fetch or delete them ([#190](https://github.com/TautvydasDerzinskas/Thingport/issues/190)) ([696c5fc](https://github.com/TautvydasDerzinskas/Thingport/commit/696c5fcfde2b4e4f85b1b72f52e6bcc0ef3b75b6))
* Grab's popup in two columns with the site you're on, and a reworked import panel ([#187](https://github.com/TautvydasDerzinskas/Thingport/issues/187)) ([bed3678](https://github.com/TautvydasDerzinskas/Thingport/commit/bed36783be45529a1ff21434fbea11cf2e795942))
* import from GrabCAD, its free CAD models and anyone's likes ([#196](https://github.com/TautvydasDerzinskas/Thingport/issues/196)) ([f6b45ea](https://github.com/TautvydasDerzinskas/Thingport/commit/f6b45ea112434b6b27e065947b56f85cbffd92fe))
* import from Makerables, its projects and the ones you saved  ([#186](https://github.com/TautvydasDerzinskas/Thingport/issues/186)) ([8dce70f](https://github.com/TautvydasDerzinskas/Thingport/commit/8dce70f2108a086545d079e6ca281fde92a891b5))
* import from OwlCAD, with Grab exporting its CAD projects ([#182](https://github.com/TautvydasDerzinskas/Thingport/issues/182)) ([50f40ba](https://github.com/TautvydasDerzinskas/Thingport/commit/50f40ba09d7a747fc22bbb0680c7b0b8b0733de6))
* import from Toymakr3D, its models and your liked products ([#185](https://github.com/TautvydasDerzinskas/Thingport/issues/185)) ([07808a9](https://github.com/TautvydasDerzinskas/Thingport/commit/07808a9d2ff482bc6c6ad48bfa4c25731ff590ec))
* **tools:** tools, installed from the repository or made by users ([#178](https://github.com/TautvydasDerzinskas/Thingport/issues/178)) ([350216c](https://github.com/TautvydasDerzinskas/Thingport/commit/350216ca55d60d28e880433b91c3e089a393fd0c))
* update a tool from its tile, without opening it first ([#192](https://github.com/TautvydasDerzinskas/Thingport/issues/192)) ([b304675](https://github.com/TautvydasDerzinskas/Thingport/commit/b30467547b9f0db4ec3c6d9ebb9d92f8774d2d3d))
* **web:** the site redone, docs on Starlight ([#202](https://github.com/TautvydasDerzinskas/Thingport/issues/202)) ([4fec2dd](https://github.com/TautvydasDerzinskas/Thingport/commit/4fec2dd50874abce517370413e20602fb8ece0ca))

# [thingport-backend-v1.3.1](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.3.0...thingport-backend-v1.3.1) (2026-10-25)


### Bug Fixes

* **extension,backend:** use eufyMake's sign-in now the site base64s mk-userinfo ([#170](https://github.com/TautvydasDerzinskas/Thingport/issues/170)) ([d8d095c](https://github.com/TautvydasDerzinskas/Thingport/commit/d8d095c3b32427f7268e2b7e6ac3b4d5cbefdb9f))

# [thingport-backend-v1.3.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.2.0...thingport-backend-v1.3.0) (2026-10-25)


### Bug Fixes

* community widgets from develop on the dev image, no duplicate weather panel ([#138](https://github.com/TautvydasDerzinskas/Thingport/issues/138)) ([6b9a478](https://github.com/TautvydasDerzinskas/Thingport/commit/6b9a478035efd2874d6808eaac632df7e37c2b32))
* **images:** apply EXIF orientation on import ([9b541ad](https://github.com/TautvydasDerzinskas/Thingport/commit/9b541adf2a062163e73cf7292f2c79a826470e1e)), closes [#140](https://github.com/TautvydasDerzinskas/Thingport/issues/140)
* import zips whose entry paths start with ./ ([#128](https://github.com/TautvydasDerzinskas/Thingport/issues/128)) ([3161366](https://github.com/TautvydasDerzinskas/Thingport/commit/31613667849384dac9cc8c5bba31ea88ea27a5d6))
* match provider hosts on a dot boundary, so look-alike domains never get a user's cookie ([#150](https://github.com/TautvydasDerzinskas/Thingport/issues/150)) ([e67924e](https://github.com/TautvydasDerzinskas/Thingport/commit/e67924ee8c18493182c5e149e5306a1e6c8269f4))
* open files in OrcaSlicer without the session token in their name ([#134](https://github.com/TautvydasDerzinskas/Thingport/issues/134)) ([5d53af3](https://github.com/TautvydasDerzinskas/Thingport/commit/5d53af3c60ce4e3e87b6dc29a9088956d62e9d27))
* provider inconsistencies found by the provider contract tests ([#152](https://github.com/TautvydasDerzinskas/Thingport/issues/152)) ([9b5317d](https://github.com/TautvydasDerzinskas/Thingport/commit/9b5317d22626a921164c88b101a90ea55707cb34))
* read every valid Content-Disposition filename on link imports ([#129](https://github.com/TautvydasDerzinskas/Thingport/issues/129)) ([e2382f8](https://github.com/TautvydasDerzinskas/Thingport/commit/e2382f801d12767be57c692c877624f30625d063))
* run the file reuse code and its tests on macOS too ([#153](https://github.com/TautvydasDerzinskas/Thingport/issues/153)) ([ba46ff5](https://github.com/TautvydasDerzinskas/Thingport/commit/ba46ff58c3ac77e070e594a3892817d1dfe25246))


### Features

* add the Pinshape provider  ([#164](https://github.com/TautvydasDerzinskas/Thingport/issues/164)) ([7cd0bca](https://github.com/TautvydasDerzinskas/Thingport/commit/7cd0bca062de072c41c7dc46f916c0b9f7036af4))
* added bulk management for tags and improved bulk removal for collections ([8eea308](https://github.com/TautvydasDerzinskas/Thingport/commit/8eea30871ad33946796c0710034be1b397aeb459))
* dashboard remade (v3) + custom dashboard widget system ([#131](https://github.com/TautvydasDerzinskas/Thingport/issues/131)) ([0dfdae5](https://github.com/TautvydasDerzinskas/Thingport/commit/0dfdae545f946d65c6141363ea9303801752ad28))
* **extension:** add new features & improve ui ([#147](https://github.com/TautvydasDerzinskas/Thingport/issues/147)) ([6ebc65b](https://github.com/TautvydasDerzinskas/Thingport/commit/6ebc65b8c9e898ec8a1eb64b7e0bcf6fdc4642c2))
* go back over stored files when file reuse is turned on ([#143](https://github.com/TautvydasDerzinskas/Thingport/issues/143)) ([76130fa](https://github.com/TautvydasDerzinskas/Thingport/commit/76130fafb7e32c269bc9451c12c258408c15ecfb))
* keep browsers signed in ([#137](https://github.com/TautvydasDerzinskas/Thingport/issues/137)) ([6d13036](https://github.com/TautvydasDerzinskas/Thingport/commit/6d13036b83bb63e6aa1a6ede5fd49c7081368130))
* **mcp:** edit_model and tools to change a model's pictures, files and category ([#163](https://github.com/TautvydasDerzinskas/Thingport/issues/163)) ([c4abb24](https://github.com/TautvydasDerzinskas/Thingport/commit/c4abb24800efb2ea1af6e7e95c60b04eae18da8f))
* **mcp:** upload_model, list_model_files and get_model_file tools ([#162](https://github.com/TautvydasDerzinskas/Thingport/issues/162)) ([3464316](https://github.com/TautvydasDerzinskas/Thingport/commit/34643164644906077fc6c56212acc80d1baa0c05)), closes [#154](https://github.com/TautvydasDerzinskas/Thingport/issues/154)
* open models in any installed slicer and download from the same menu ([#133](https://github.com/TautvydasDerzinskas/Thingport/issues/133)) ([f2e71f6](https://github.com/TautvydasDerzinskas/Thingport/commit/f2e71f63c5353d639eafa3c2d2654d7e390a90c2))
* share identical model files between users via copy-on-write clones ([#132](https://github.com/TautvydasDerzinskas/Thingport/issues/132)) ([bc31127](https://github.com/TautvydasDerzinskas/Thingport/commit/bc31127f9dc7edb648dddcd5053a216e011625bc)), closes [#130](https://github.com/TautvydasDerzinskas/Thingport/issues/130)
* share identical supporting files and images between users ([#142](https://github.com/TautvydasDerzinskas/Thingport/issues/142)) ([e7df2f9](https://github.com/TautvydasDerzinskas/Thingport/commit/e7df2f9307403160590873566b5a799b72c816b0))

# [thingport-backend-v1.2.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.1.0...thingport-backend-v1.2.0) (2026-10-21)


### Bug Fixes

* address card preview review comments ([678c480](https://github.com/TautvydasDerzinskas/Thingport/commit/678c4802d74c16aee75f3f62ebee51cebd8f7037))
* announce each version once, and don't flash old notes on reopen ([58eb011](https://github.com/TautvydasDerzinskas/Thingport/commit/58eb01179346dd12d78ae8a23e4c27e3e255e681))
* check an imported model's description once its import is done ([6555875](https://github.com/TautvydasDerzinskas/Thingport/commit/6555875e29f7cfafc4b1a2db897a7cc59db626ff))
* count only MakerWorld profiles with an id before taking the raw files ([8affbbb](https://github.com/TautvydasDerzinskas/Thingport/commit/8affbbb6c3de73b9bafb505d4e8877832378c436))
* count suffixed renames, roll back failed theme saves, keep reset dialog open on error ([1a44b87](https://github.com/TautvydasDerzinskas/Thingport/commit/1a44b87cdc875fa92d23976eff44e48bb5dc727b))
* guard tag rewrites against concurrent edits, pluralise merge count, fix lt wording ([ef14f54](https://github.com/TautvydasDerzinskas/Thingport/commit/ef14f54221160dc416b8553f36aaab59d2dd7d47))
* harden mesh check against bad indices and tidy review follow-ups ([8b4653e](https://github.com/TautvydasDerzinskas/Thingport/commit/8b4653e415588b6cda7cae434052e4703f3abf7a))
* keep non-ASCII names readable in zip downloads ([060be2f](https://github.com/TautvydasDerzinskas/Thingport/commit/060be2f6920140dc005149b60f957accdd6831ac))
* keep skipped releases with curated notes, and show a failed copy ([60ee06b](https://github.com/TautvydasDerzinskas/Thingport/commit/60ee06ba438e266f545972870fc6c959b29cf05f))
* leave room for a reasoning model's thinking in the AI token budget ([5dc6ff6](https://github.com/TautvydasDerzinskas/Thingport/commit/5dc6ff67a3166fbe6aec2034c594d7b22262a9c2))
* list a nested pictures folder's files as its own model's ([67bea14](https://github.com/TautvydasDerzinskas/Thingport/commit/67bea149a92803472d30d5e1e4f64b77427b3071))
* **mcp:** rank list_tags by use and let it narrow, instead of every tag at once ([04e9719](https://github.com/TautvydasDerzinskas/Thingport/commit/04e97197d7ede73743c6692ad1317e437dfaa69b))
* retry a dashboard row's render when its url changes ([401cc38](https://github.com/TautvydasDerzinskas/Thingport/commit/401cc38461a9650b430998cf02aea4a11fdc34f7))
* touch only a model's own pictures, check picture files once, drop plate folders for other files ([ecc551e](https://github.com/TautvydasDerzinskas/Thingport/commit/ecc551ef2771e0d35be57face89547a3a5a54c23))


### Features

* add render colour, graphite accent and hover slideshow toggle ([926c5d3](https://github.com/TautvydasDerzinskas/Thingport/commit/926c5d345b9e52479cf083230fa9bc7839b97ca6))
* admin MCP access, token permissions dialog, and review fixes ([dec1b0d](https://github.com/TautvydasDerzinskas/Thingport/commit/dec1b0dbe3f8566a77bc981017ed29a0bbbc3703))
* **backend:** MCP endpoint at /api/mcp, with tools chosen per API token ([8567f19](https://github.com/TautvydasDerzinskas/Thingport/commit/8567f195c07254b48710fc7fd9f6679a25b2555f))
* **backend:** MCP tools that import models and file them into collections ([a36a996](https://github.com/TautvydasDerzinskas/Thingport/commit/a36a99639a1537d098f58e0555bf6af9da167550))
* check models for print problems when they are opened ([f913710](https://github.com/TautvydasDerzinskas/Thingport/commit/f913710cc4d1ad045b818b7fbff4d0a2cdeab9c3))
* import MakerWorld models that have only raw files ([437d85b](https://github.com/TautvydasDerzinskas/Thingport/commit/437d85be146d8a8c8fd04f7a626fc46605389a54))
* keep a model's pictures and supporting files beside its model files ([0d505b7](https://github.com/TautvydasDerzinskas/Thingport/commit/0d505b716a4cc496db0b3e5edcbf138bf5594da7))
* let a release update without notifying users ([aab83df](https://github.com/TautvydasDerzinskas/Thingport/commit/aab83df8861a1898d41a0c66c31a99069228d5e0))
* let users choose what their API token can read over the REST API ([88949d9](https://github.com/TautvydasDerzinskas/Thingport/commit/88949d9d8c8ab5ec575429d9bd6a8a4816acfaac))
* let users pick an accent color ([d26f730](https://github.com/TautvydasDerzinskas/Thingport/commit/d26f730bee0ec65597c68f97c0b05f327e673653))
* reset categories to the starter tree, previewing what changes ([f8424dc](https://github.com/TautvydasDerzinskas/Thingport/commit/f8424dcb2306c0bf2c3f4c4aa15f596594020ae6))
* show what's new after an update ([aebc0ac](https://github.com/TautvydasDerzinskas/Thingport/commit/aebc0ac97eddc75dfbb666a22efd6407070f810b))
* sort, bulk actions and merge for collections and tags ([a0dbba8](https://github.com/TautvydasDerzinskas/Thingport/commit/a0dbba80587d771eb37950c195e61f77b3a83c74))
* tint generated model renders with the accent ([908ae80](https://github.com/TautvydasDerzinskas/Thingport/commit/908ae80b5b6db48c645ab2be44b6e0a102447e0e))


### Performance Improvements

* **backend:** load a listing's files for the returned page only ([0da5db6](https://github.com/TautvydasDerzinskas/Thingport/commit/0da5db6536f11a6af03e8b05923204f47aaab0f9))

# [thingport-backend-v1.1.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.0.2...thingport-backend-v1.1.0) (2026-10-20)


### Bug Fixes

* add validation and improve error handling in sync operations ([7c3c7ec](https://github.com/TautvydasDerzinskas/Thingport/commit/7c3c7ec90298672150219ea18c44ac37bc40280c))
* correct category updates and improve NexPrint error handling ([1cf2903](https://github.com/TautvydasDerzinskas/Thingport/commit/1cf2903b8efd9e13f71b50e4e768f7930c1382eb))
* detect Cults3D clearance cookie in Cloudflare partitions ([2f66ed6](https://github.com/TautvydasDerzinskas/Thingport/commit/2f66ed682b1bc61b0a6c456db23aedbc15193eb1))
* handle malformed tokens, add refresh concurrency control, and improve list URL validation ([44f4bf2](https://github.com/TautvydasDerzinskas/Thingport/commit/44f4bf26354675ce41ee0c7e2684d3fe9384e70f))
* Makerworld profile thumbnails being all the same ([c6c8161](https://github.com/TautvydasDerzinskas/Thingport/commit/c6c8161a74dceca83d0827fec00735763ce76428))
* models with images should use them as thumbnails ([cf0653b](https://github.com/TautvydasDerzinskas/Thingport/commit/cf0653b005e9339a8cd0f200a7ef4a7e6f028f75))
* page a Thangs collection to the end without a total ([68a1481](https://github.com/TautvydasDerzinskas/Thingport/commit/68a14817079d8cc3bd275cfe4badf7bc16084194))
* **printService:** restore file on failed plate database update ([03fdd83](https://github.com/TautvydasDerzinskas/Thingport/commit/03fdd836a5889e9f06deea8d2311d69cae27efa1))
* tell print profiles apart by name and picture on every provider ([f34a488](https://github.com/TautvydasDerzinskas/Thingport/commit/f34a488fb21b69b50e8170105f5933f70cf46f01))


### Features

* add Cults3D provider ([930b9b4](https://github.com/TautvydasDerzinskas/Thingport/commit/930b9b48dba5c2375d4fccf2e59ced2965e87711))
* add MyMiniFactory as a provider ([a7a9190](https://github.com/TautvydasDerzinskas/Thingport/commit/a7a91902a0f43d47741e8cb52c1ec294f143fadb))
* add Thangs provider ([2591714](https://github.com/TautvydasDerzinskas/Thingport/commit/2591714c0cd44b086c0cb3c94d11e99c8262fe81))
* enable Creality Cloud provider ([772b1ac](https://github.com/TautvydasDerzinskas/Thingport/commit/772b1acfef609796015b51db186012e717124bc5))
* enable NextPrint provider ([4037151](https://github.com/TautvydasDerzinskas/Thingport/commit/4037151e4aaa6a744469b52ef60f999b343e085a))
* multi-select models in grids with bulk actions ([fe5dbec](https://github.com/TautvydasDerzinskas/Thingport/commit/fe5dbecdc5a76ab43eec39a5dd432626a9eaf2f6)), closes [#91](https://github.com/TautvydasDerzinskas/Thingport/issues/91)
* pick mapped provider categories by name ([87db3f0](https://github.com/TautvydasDerzinskas/Thingport/commit/87db3f0ff0346a2811ea4b4659056e9e5928df22))
* preview dashboard panels as tiles and add an activity heatmap panel ([c65e712](https://github.com/TautvydasDerzinskas/Thingport/commit/c65e712a31c30c0c0621c440a50a4e3f256dfb42))
* **providers:** enable MakerOnline provider ([5bf3457](https://github.com/TautvydasDerzinskas/Thingport/commit/5bf3457e8c5a5448c97f12fb0ac9101137884dca))
* **providers:** enable Snapmaker Space provider ([ac5bf25](https://github.com/TautvydasDerzinskas/Thingport/commit/ac5bf253c7c3a09abd0ce90e8c24539004f0f879))
* replace the AI Thinking toggle with a per-connection reasoning effort ([b30b0ce](https://github.com/TautvydasDerzinskas/Thingport/commit/b30b0cefd82691d391a9144d40efbd178ffbb331))

# [thingport-backend-v1.0.2](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.0.1...thingport-backend-v1.0.2) (2026-10-18)


### Bug Fixes

* download from Thingiverse with a Chrome TLS fingerprint ([8e6e5b2](https://github.com/TautvydasDerzinskas/Thingport/commit/8e6e5b2e0ee63b8d3c09bbbd3a086ad5543d2974))
* ensure Thingiverse gets browser agent ([40d36a4](https://github.com/TautvydasDerzinskas/Thingport/commit/40d36a4b20fc70133721f0ff60edf1240fa69030))

# [thingport-backend-v1.0.1](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-backend-v1.0.0...thingport-backend-v1.0.1) (2026-10-17)


### Bug Fixes

* rename Thingiverse Access Token to App Token to match what it provides ([cc41076](https://github.com/TautvydasDerzinskas/Thingport/commit/cc4107694aa0f35a234099a1fabaa840663cd29e))
* retry file downloads blocked by Cloudflare or rate limits ([b7c2f36](https://github.com/TautvydasDerzinskas/Thingport/commit/b7c2f36aced158b74072cb1f3507f4d83c58edf5))

# thingport-backend-v1.0.0 (2026-10-17)


### Bug Fixes

* 3mf model preview default to proper solid ([46b8687](https://github.com/TautvydasDerzinskas/Thingport/commit/46b8687d1d25c7b62307340b28108fe8966fa269))
* adjust downloads page ([58c773b](https://github.com/TautvydasDerzinskas/Thingport/commit/58c773b955131af5a4ae8e9c3d9ccc4255f23d8b))
* **ai:** disable categorization when last model is deleted ([bfc3fa0](https://github.com/TautvydasDerzinskas/Thingport/commit/bfc3fa0d72f86eeb508031a2457c9574a4421eca))
* **ai:** explain answers cut off by the token limit, and log AI and import runs ([#16](https://github.com/TautvydasDerzinskas/Thingport/issues/16)) ([7488793](https://github.com/TautvydasDerzinskas/Thingport/commit/748879311acebf47929bac613cce85ba4f0dc265))
* **ai:** show why a recategorization failed ([5fcadfb](https://github.com/TautvydasDerzinskas/Thingport/commit/5fcadfb179eeb8f40bb597a2826fa65f605ee256))
* allow replacing a model's only file in the edit dialog ([fc3f3ef](https://github.com/TautvydasDerzinskas/Thingport/commit/fc3f3efd48b9e926549773610e9d218780a28f21))
* big collection import printables ([8cb97bd](https://github.com/TautvydasDerzinskas/Thingport/commit/8cb97bd315a7a4a53c1879432679cdeb6f42bf71))
* correct multi-part 3MF previews and stop risky in-browser fallback ([65236c5](https://github.com/TautvydasDerzinskas/Thingport/commit/65236c5803b0624eced5fea069cd9594abeeeade))
* count queued links as models and let imported images replace 3D renders ([dd4d259](https://github.com/TautvydasDerzinskas/Thingport/commit/dd4d2592eae358357f71be13ac305d7219381d30))
* couple ux improvements ([030b155](https://github.com/TautvydasDerzinskas/Thingport/commit/030b1553e170b75c46766ee285dad21f0608e957))
* decode UTF-8 filenames delivered in the Latin-1 Content-Disposition header ([#3](https://github.com/TautvydasDerzinskas/Thingport/issues/3)) ([b732992](https://github.com/TautvydasDerzinskas/Thingport/commit/b73299222a3c086d6663bc2c59a7b7f0902ac755))
* derive the 3D preview memory budget from available memory ([5685514](https://github.com/TautvydasDerzinskas/Thingport/commit/5685514da632c4aa407d8e79d5f0ffddac479815))
* distinguish Thingiverse rate limits from auth errors and add AI run logging ([c5e5ab4](https://github.com/TautvydasDerzinskas/Thingport/commit/c5e5ab460e336e2b4eb071f8928d77b96cc36ea4))
* **extension:** check a MakerWorld collection against the library in one call ([44c687b](https://github.com/TautvydasDerzinskas/Thingport/commit/44c687b3ae7ba96a7246ece73d79212733cfd449))
* file upload file name utf8 issues ([6d34243](https://github.com/TautvydasDerzinskas/Thingport/commit/6d34243b89fe5f4e08f1fe9cc1fcb784d55d447d))
* import issues ([0d1efdb](https://github.com/TautvydasDerzinskas/Thingport/commit/0d1efdba02149f00ac3d0aca279cbe35e7b1e97e))
* importing models due preview generation uses all resources ([355833c](https://github.com/TautvydasDerzinskas/Thingport/commit/355833ca240865bf89684c4cb4bf05eb4648ddc6))
* **import:** limit manual CAPTCHA cooloff lifts to one per 5 minutes, require value on captcha keys ([bf083bc](https://github.com/TautvydasDerzinskas/Thingport/commit/bf083bcb26d2d49cafdc270523a210a15ad918da))
* **import:** stop flagging models that mention robots as a MakerWorld CAPTCHA, and let a manual retry try again ([#18](https://github.com/TautvydasDerzinskas/Thingport/issues/18)) ([d70dcfe](https://github.com/TautvydasDerzinskas/Thingport/commit/d70dcfeac2c788686728598c6d3c61b9f4cce369))
* improve bookmarks ui ([01f8812](https://github.com/TautvydasDerzinskas/Thingport/commit/01f8812cef9abf45824038d735eed6d9b2d9f731))
* include MakerWorld gallery images when importing from the model page ([e87eb39](https://github.com/TautvydasDerzinskas/Thingport/commit/e87eb39ab6aa0cb8f8ea465c0407f0ae8c71b6e0))
* make link-authors test deterministic ([9ada95b](https://github.com/TautvydasDerzinskas/Thingport/commit/9ada95b0a23fc949de3a57f413f423edddfd587a))
* make storage template collection and creator tokens reflect real data ([32710f2](https://github.com/TautvydasDerzinskas/Thingport/commit/32710f25e7b1011b9dc85bbbb67d403f6381a14a))
* make sure authors are removed when no models assigned to them ([55f5aaa](https://github.com/TautvydasDerzinskas/Thingport/commit/55f5aaa4a0473e23f87933f2347e7ef1bd75bb45))
* maker world importing ([476895f](https://github.com/TautvydasDerzinskas/Thingport/commit/476895f72f2d5327b1b193d8bfb7eddb4bb3c38e))
* MakerWorld author to print linking ([60eb0b9](https://github.com/TautvydasDerzinskas/Thingport/commit/60eb0b90feb2fefb1296a07a792ca0965a1e39ba))
* Makerworld import issues + allowing import different profiles ([303ab91](https://github.com/TautvydasDerzinskas/Thingport/commit/303ab918ea9b1f2d6866baf89f11b601364a1a36))
* minor adjustments in regards of import redirects and authors ([f187b9f](https://github.com/TautvydasDerzinskas/Thingport/commit/f187b9f25ec2cadf12ca03430c601ec0077b27bc))
* minor fixes along admin ([75de79c](https://github.com/TautvydasDerzinskas/Thingport/commit/75de79c4bcf6cc30bd79739bc8ff729718088244))
* minor fixes in UI ([f93bfc7](https://github.com/TautvydasDerzinskas/Thingport/commit/f93bfc7db4de24d07d03d30cfa51d988a87f76da))
* more than 11 models printables import ([27948c0](https://github.com/TautvydasDerzinskas/Thingport/commit/27948c01eef2202d851098f82972194c67f47d63))
* move preview generation to own separate thread ([ba08d30](https://github.com/TautvydasDerzinskas/Thingport/commit/ba08d30e1ee5685c67260886d4edb87e82332e1d))
* profile menu chips ([f903abc](https://github.com/TautvydasDerzinskas/Thingport/commit/f903abcd293b77adce74f0d786b6fa462ff4ef3b))
* show a proper error message when MakerWorld cookie fails due flareSolverr ([a81765e](https://github.com/TautvydasDerzinskas/Thingport/commit/a81765e1caff377ef442d3202ecebb6b566ebf92))
* skip a stale MakerWorld defaultInstanceId when picking the print profile ([#15](https://github.com/TautvydasDerzinskas/Thingport/issues/15)) ([d5ae809](https://github.com/TautvydasDerzinskas/Thingport/commit/d5ae80951cf69a9a4db118eee4f68d332f0af17a)), closes [#14](https://github.com/TautvydasDerzinskas/Thingport/issues/14)
* update Makerworld import logic ([3bc4f9c](https://github.com/TautvydasDerzinskas/Thingport/commit/3bc4f9c96dfe0b07de83d3fbff113efb3d14a2a1))
* various small UI issues ([8ba368e](https://github.com/TautvydasDerzinskas/Thingport/commit/8ba368e209c7d56e4ee48e5bf042e777f19d5b0a))


### Features

* ability to link multiple AIs ([56f173a](https://github.com/TautvydasDerzinskas/Thingport/commit/56f173a20b574014f5a29c6c8bbcc38f71c3dda8))
* accept MakerWorld page data sent with an extension import ([616a8b8](https://github.com/TautvydasDerzinskas/Thingport/commit/616a8b82c3657727b80da1fa924f35a32ca46d38))
* add ability to enable catpcha ([6a6a87e](https://github.com/TautvydasDerzinskas/Thingport/commit/6a6a87e38d8a8b65edf137171dfb6ff15dde3976))
* add admin job to refetch all user descriptions ([0cc27c9](https://github.com/TautvydasDerzinskas/Thingport/commit/0cc27c9eb618154c477dac5bd9cb1361eb7d291c))
* add Anycubic Slicer Next, Elegoo Slicer and Snapmaker Orca slicer options ([9dd3e69](https://github.com/TautvydasDerzinskas/Thingport/commit/9dd3e693e09efadb958b7ed31713310aad99f9c8))
* add author hover popover preview card ([864ec1c](https://github.com/TautvydasDerzinskas/Thingport/commit/864ec1cacdcf85a2f49a3ac64054178739ee36c5))
* add author linking admin trigger ([2a3434f](https://github.com/TautvydasDerzinskas/Thingport/commit/2a3434f126a92eb44e4ee633394146e8942f2a9a))
* add author page ([45b6bac](https://github.com/TautvydasDerzinskas/Thingport/commit/45b6bac574c69e376f982c18c71f7a3306176cd0))
* add captcha options for changing password and email ([21f91d6](https://github.com/TautvydasDerzinskas/Thingport/commit/21f91d62758e894488a18663adecc998f1a207a6))
* add collections ([b5568d3](https://github.com/TautvydasDerzinskas/Thingport/commit/b5568d35e61734f18504ddf697a8a78bf5521da6))
* add consume folder support ([e22f579](https://github.com/TautvydasDerzinskas/Thingport/commit/e22f57903f3c3f564e92a085eef99c4877127723))
* add first version of search ([83e0beb](https://github.com/TautvydasDerzinskas/Thingport/commit/83e0bebf45836017c3181b7ded881153b7e84451))
* add flaresolverr ([d8c2ef2](https://github.com/TautvydasDerzinskas/Thingport/commit/d8c2ef20ffe226df89c2a5bc64124d73aa5c17ec))
* add proper auth ([be45bac](https://github.com/TautvydasDerzinskas/Thingport/commit/be45bacbea7e313253c4cccc0a3dc633ad3b2876))
* add rich text formatting toolbar to model descriptions ([d49d7c9](https://github.com/TautvydasDerzinskas/Thingport/commit/d49d7c99196633d85b7ae3d375edd5f45e919829))
* add sanitized bambu 3mf open option ([0d8cd62](https://github.com/TautvydasDerzinskas/Thingport/commit/0d8cd62fa7837875591cad5bd58bd968bd7862e1))
* add setting to customize dashboard model thumbnail appearance ([163d73f](https://github.com/TautvydasDerzinskas/Thingport/commit/163d73f2a79b6e1a5c3721b996aef7c8310c93bf))
* add sorting and ect ([312c6be](https://github.com/TautvydasDerzinskas/Thingport/commit/312c6be706ec3f49356f71cb933bc78d0d64b71e))
* add tags route ([6990c2f](https://github.com/TautvydasDerzinskas/Thingport/commit/6990c2ff9f200ebd27c4deaafd47e0c3867b849c))
* add to collections modals ([1d8443e](https://github.com/TautvydasDerzinskas/Thingport/commit/1d8443e069a3bce13692f1d64cd071f8c6edf46c))
* add users activity page ([6533781](https://github.com/TautvydasDerzinskas/Thingport/commit/6533781a2141e720e953089a5fd55c2ddc5c4685))
* admin panel remake ([2bce5a2](https://github.com/TautvydasDerzinskas/Thingport/commit/2bce5a20497e8523f9d73fba83e30c3cb2f1917f))
* admin sidebar change and system health check view ([#48](https://github.com/TautvydasDerzinskas/Thingport/issues/48)) ([92161f8](https://github.com/TautvydasDerzinskas/Thingport/commit/92161f8cf801ea57ac229cf91e07190417e7b216))
* administration settings remake + OIDC support ([#49](https://github.com/TautvydasDerzinskas/Thingport/issues/49)) ([9a22386](https://github.com/TautvydasDerzinskas/Thingport/commit/9a2238691d8b079adf7bfb4becebc9cf01cb6cad))
* **admin:** manage user roles and delete users, with an instance owner ([9d41c4d](https://github.com/TautvydasDerzinskas/Thingport/commit/9d41c4dee3333677b964d2d0baede8ce45d5aa45))
* AI features split, categorisation UX updates ([e542cc4](https://github.com/TautvydasDerzinskas/Thingport/commit/e542cc4473cb57ad5281b06d15518e10ade8f843))
* **ai:** accept the provider base URL with or without /v1 ([29c54ba](https://github.com/TautvydasDerzinskas/Thingport/commit/29c54bac117077e9ee2dabed068baf6dfb56386b))
* **AI:** add improved descriptions ([97f17e4](https://github.com/TautvydasDerzinskas/Thingport/commit/97f17e4fa35aa03db4ce8ac17b8419100efc333c))
* allow bookmarking collections ([4f40803](https://github.com/TautvydasDerzinskas/Thingport/commit/4f408031b43d97e7040df21ddbbf259bfce65456))
* allow disabling registrations + invitation system ([91ffbf5](https://github.com/TautvydasDerzinskas/Thingport/commit/91ffbf5441dec0bedde4fd901c1bdca18a2b7267))
* allow downloading collection and tag models in bulk ([d3c651c](https://github.com/TautvydasDerzinskas/Thingport/commit/d3c651c05d2fa0e16f55546189cd5965997fd216))
* allow import thingiverse likes & collections ([ac32d03](https://github.com/TautvydasDerzinskas/Thingport/commit/ac32d03071d139ec4a8bdaed0017686cd68d700f))
* allow multiple meta category ids ([8450885](https://github.com/TautvydasDerzinskas/Thingport/commit/8450885ea19df6e505c6b3d5c0f3f061c462b09a))
* allow open in Cura slicer ([e84fbca](https://github.com/TautvydasDerzinskas/Thingport/commit/e84fbca5f9bfc2040c86cb07ffe421c75bffd212))
* allow toggling off author previews per user ([711ece0](https://github.com/TautvydasDerzinskas/Thingport/commit/711ece0f62bff1c93f951024f5f98bac582e7dd2))
* anable complex model simplification ([7464583](https://github.com/TautvydasDerzinskas/Thingport/commit/746458378052fa228465261cceca1a71dea58c34))
* **api-tokens:** add per-user API tokens with generation and revocation ([469641d](https://github.com/TautvydasDerzinskas/Thingport/commit/469641de181b76bf463357548fa314b777ab1f4d))
* **auth:** add password reset flow ([3a05fae](https://github.com/TautvydasDerzinskas/Thingport/commit/3a05fae555d3a553196487930f636ade4f9348e8))
* author linking and other minor author changes ([589a5f4](https://github.com/TautvydasDerzinskas/Thingport/commit/589a5f464abdd675afe1ef8f63fe2ed843823043))
* browse private collections functionality ([b619084](https://github.com/TautvydasDerzinskas/Thingport/commit/b619084be7ed060d02cd6ba473a196e7ba0859de))
* bulk feature changes ([7d18539](https://github.com/TautvydasDerzinskas/Thingport/commit/7d185395a355f327472652a054ba4a6a01800ba6))
* **categories:** add toggle between categories and folders ([33400fa](https://github.com/TautvydasDerzinskas/Thingport/commit/33400fa12803e1e7588a13fb200061b916062b80))
* **categories:** allow moving subcategories between parent categories ([172270f](https://github.com/TautvydasDerzinskas/Thingport/commit/172270fce81f4f713b295bde33e3bd853fcbc582))
* **categories:** allow unlimited depth of categories ([04f3106](https://github.com/TautvydasDerzinskas/Thingport/commit/04f3106ce84f94c92a08b42fa2546c4e050c1f98))
* categorize models with an OpenAI-compatible AI provider ([#11](https://github.com/TautvydasDerzinskas/Thingport/issues/11)) ([708a938](https://github.com/TautvydasDerzinskas/Thingport/commit/708a93822a40a69249232f52de8296006c33b7ae))
* chrome estensions Thingport grab ([7d53efb](https://github.com/TautvydasDerzinskas/Thingport/commit/7d53efb785469248b7d3be20fbf5af499a062090))
* collection impoort ([031cdf3](https://github.com/TautvydasDerzinskas/Thingport/commit/031cdf39902e212e24e0cb74d3cdbb8e7450a3a6))
* collection import pt2 ([f04ca0c](https://github.com/TautvydasDerzinskas/Thingport/commit/f04ca0c8b80bbc995084309c463896ffc32c7997))
* **collection-sync:** allow syncing collections with provider collections ([ef9152d](https://github.com/TautvydasDerzinskas/Thingport/commit/ef9152df6cd0edee4fff8355434c9e2e09f73731)), closes [#10](https://github.com/TautvydasDerzinskas/Thingport/issues/10)
* **collections:** add many models to a collection in one call ([acfa844](https://github.com/TautvydasDerzinskas/Thingport/commit/acfa844ebe62ee635941a2a6d499083cf4856d47))
* **collections:** turn sync on from Thingport, picking the provider's collection ([1131700](https://github.com/TautvydasDerzinskas/Thingport/commit/1131700ec5eb53801a85c842143717c66696d8d8))
* dashboard implementation ([cf5c8a9](https://github.com/TautvydasDerzinskas/Thingport/commit/cf5c8a958462bb0193379966696aa11935d72d1b))
* **dashboard:** add clock, weather, and featured-model widgets ([c71154a](https://github.com/TautvydasDerzinskas/Thingport/commit/c71154a83eb897122488a7c619cf38732eb4be44))
* **dashboard:** make dashboard panes toggleable ([3d1c851](https://github.com/TautvydasDerzinskas/Thingport/commit/3d1c851ad7baa007f883499d310c438f97c2b264))
* default categories for new users ([cefc27f](https://github.com/TautvydasDerzinskas/Thingport/commit/cefc27f23fd25e9693bcdc0f43b3e1b9c11f646c))
* edit model functionality ([37ac318](https://github.com/TautvydasDerzinskas/Thingport/commit/37ac318e40dff826d6081657cb59e4f3c30a4b5e))
* enable back flaresolverr ([ead9751](https://github.com/TautvydasDerzinskas/Thingport/commit/ead97510d4f4b39109e74f8921bc2b1fceb4dca3))
* extend dashboard settings with layouts ([2813237](https://github.com/TautvydasDerzinskas/Thingport/commit/2813237e037c9559b2d4beb161afffed5628c4b0))
* **extension:** improve loading messaging + make queue admin-only ([67a31cc](https://github.com/TautvydasDerzinskas/Thingport/commit/67a31cc94052fda9faf1daf831b6fbf5ce7b53e9))
* **flaresolverr:** make URL configurable in admin settings ([5fa6c40](https://github.com/TautvydasDerzinskas/Thingport/commit/5fa6c403247e497c0dece4e8e3e1d28d1e25b484))
* handle download limit error gracefully ([fd7c26a](https://github.com/TautvydasDerzinskas/Thingport/commit/fd7c26a760b82142b8be74634f1461e2007d5ab1))
* import all designer or all MakerWorld print profiles of a model ([101aa03](https://github.com/TautvydasDerzinskas/Thingport/commit/101aa03f9c7526287847afd60d8733dfb0125db5))
* import author details from makerworld ([b16c27b](https://github.com/TautvydasDerzinskas/Thingport/commit/b16c27bc1e4f107598824814a406043478ec609f))
* improve model details page ([d5db3d3](https://github.com/TautvydasDerzinskas/Thingport/commit/d5db3d3b18ca7844f4b2abda687b78757d8c0302))
* improve model details page ([05fae4c](https://github.com/TautvydasDerzinskas/Thingport/commit/05fae4c93fe9e466d3443f2a909df8c9298b7ee0))
* increase MakerWorld pacing ([fa75ae1](https://github.com/TautvydasDerzinskas/Thingport/commit/fa75ae1219334c98c675665ae5010d7c93cf176c))
* initial commit ([a8fef7d](https://github.com/TautvydasDerzinskas/Thingport/commit/a8fef7d4913d1096beaabc4cd78b9c3a6b7d3c86))
* link import queue with an admin page and send-to-queue in the extension, plus update from source ([#6](https://github.com/TautvydasDerzinskas/Thingport/issues/6)) ([96da36a](https://github.com/TautvydasDerzinskas/Thingport/commit/96da36ae7999ab5c91bf076a727922a0dbdad0ec))
* make print count be more interactive ([8e4f7dd](https://github.com/TautvydasDerzinskas/Thingport/commit/8e4f7ddf47de719b4da95753e1741e97f5de353c))
* make sure thingiverse token is verified ([9d07db9](https://github.com/TautvydasDerzinskas/Thingport/commit/9d07db9dc9c9cc3ef468ebdac96b9e2affe3132e))
* make ttl configurable in admin ([6c66e7b](https://github.com/TautvydasDerzinskas/Thingport/commit/6c66e7b615e4ebb8d18feea00330636b533fdad7))
* **notifications:** reinvent notifications ([1408b09](https://github.com/TautvydasDerzinskas/Thingport/commit/1408b09c5989499b38ee0effd1b7c29661a233a5))
* pause guided MakerWorld imports on a CAPTCHA, and fix localized and long collection imports ([627a442](https://github.com/TautvydasDerzinskas/Thingport/commit/627a442d53a709f41e42bc508af7305aca5578a1))
* printables importing ([47a0ddd](https://github.com/TautvydasDerzinskas/Thingport/commit/47a0dddf9337e2624505bc2acf3be5e6e9b1033a))
* rebrand from PrintStash to Thingport ([56de86d](https://github.com/TautvydasDerzinskas/Thingport/commit/56de86d5b5367fe593587bee73c1ca730e356ae5))
* **search:** add ability to load search active views ([90a9942](https://github.com/TautvydasDerzinskas/Thingport/commit/90a9942d1b9966bdcf0558e8d5b986af79a625bf))
* **search:** add option to see all results ([ad27e95](https://github.com/TautvydasDerzinskas/Thingport/commit/ad27e950a9048a4e50ab67196fbd42d61db86f89))
* show available models in model input ([8718d82](https://github.com/TautvydasDerzinskas/Thingport/commit/8718d82ab3b4afe0565e0d0a8dddb6de540493fc))
* show model usage in memory size ([2813d47](https://github.com/TautvydasDerzinskas/Thingport/commit/2813d47049817697e3c74ba0db82217c2912111d))
* support Markdown with embedded images in model descriptions ([97f0eea](https://github.com/TautvydasDerzinskas/Thingport/commit/97f0eea4c267612c8b78546d43129550dfac4dc8))
* **sync:** notify on enable, change defaults to daily and designer profiles ([9334438](https://github.com/TautvydasDerzinskas/Thingport/commit/9334438a521a2a5f9a39f6af4d892ac2465c02ce))
* **sync:** pause syncs while a provider isn't connected, and hand back models blocked by it ([6993a4c](https://github.com/TautvydasDerzinskas/Thingport/commit/6993a4c4231b9e80db9eb13c27ab97fc89e9ac01))
* system notifications updates, Thingport grab in System health check, node 24+ ([#52](https://github.com/TautvydasDerzinskas/Thingport/issues/52)) ([358dfc1](https://github.com/TautvydasDerzinskas/Thingport/commit/358dfc1a03a178115642d41423f40586cd879b90))
* **tags:** add pagination, thumbnails, and tag deletion ([cdf0a53](https://github.com/TautvydasDerzinskas/Thingport/commit/cdf0a53251e1ef6d507b15735ad3cae7406b00de))
* various major UI & UX improvements ([7b1f718](https://github.com/TautvydasDerzinskas/Thingport/commit/7b1f718c74485b79c9117469ff35aa4c661f6829))


### Performance Improvements

* **tags:** render tag mosaics on the server and size pages to the screen ([eefbde1](https://github.com/TautvydasDerzinskas/Thingport/commit/eefbde1bb5c64bd0860e2613a79e768a0f0e6891))
